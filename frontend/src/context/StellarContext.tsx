/* eslint-disable react-refresh/only-export-components */
import React, { createContext, useContext, useState, useEffect, ReactNode, useCallback, useRef } from "react";
import { io, type Socket } from 'socket.io-client';
import { StellarWalletsKit, Networks } from '@creit.tech/stellar-wallets-kit';
import { FreighterModule } from '@creit.tech/stellar-wallets-kit/modules/freighter';
import { AlbedoModule } from '@creit.tech/stellar-wallets-kit/modules/albedo';
import { xBullModule } from '@creit.tech/stellar-wallets-kit/modules/xbull';
import { server, CROWDFUND_CONTRACT_ID, RPC_URL } from '../config';
import { useToast } from '../components/Toast';
import {
  fetchCampaignStateData,
  fetchRecentEventsData,
  CampaignState,
  DonationEvent,
  useFactoryContract,
} from '../hooks/useCrowdfundingContract';

StellarWalletsKit.init({
  network: Networks.TESTNET,
  selectedWalletId: 'freighter',
  modules: [new FreighterModule(), new AlbedoModule(), new xBullModule()],
});

export type { CampaignState, DonationEvent };

export interface CustomCampaign {
  id: string;
  title: string;
  addedAt: number;
}

interface StellarContextType {
  isConnecting: boolean;
  pubKey: string;
  balance: string | null;
  appError: string;
  campaign: CampaignState | null;
  recentDonations: DonationEvent[];
  activeContractId: string;
  globalCampaigns: CustomCampaign[];
  setActiveContractId: (id: string) => void;
  fetchGlobalCampaigns: () => Promise<void>;
  connectWallet: () => Promise<void>;
  disconnectWallet: () => void;
  fetchBalance: (publicKey: string) => Promise<void>;
  fetchCampaignState: () => Promise<void>;
  addDonationEvent: (event: DonationEvent) => void;
  /** Bumped on every milestone socket event; a milestone's status can change without the campaign state changing. */
  milestoneVersion: number;
}

export const StellarContext = createContext<StellarContextType | undefined>(undefined);

export function StellarProvider({ children }: { children: ReactNode }) {
  const [pubKey, setPubKey] = useState(() => localStorage.getItem('stellarPubKey') || '');
  const { toast } = useToast();
  const [isConnecting, setIsConnecting] = useState(false);
  const [milestoneVersion, setMilestoneVersion] = useState(0);
  const [balance, setBalance] = useState<string | null>(null);
  const [appError, setAppError] = useState('');
  
  const [activeContractId, setActiveContractIdState] = useState(() => {
    // Read from URL query param if present, else localStorage, else default
    const urlParams = new URLSearchParams(window.location.search);
    const queryId = urlParams.get('campaign');
    if (queryId) return queryId;
    return localStorage.getItem('activeContractId') || CROWDFUND_CONTRACT_ID;
  });

  const [globalCampaigns, setGlobalCampaigns] = useState<CustomCampaign[]>([]);
  const { fetchAllCampaigns, fetchCampaignMetadata } = useFactoryContract();

  const [campaign, setCampaign] = useState<CampaignState | null>(null);
  const [recentDonations, setRecentDonations] = useState<DonationEvent[]>([]);

  const socketRef = useRef<Socket | null>(null);
  const isSocketConnectedRef = useRef(false);

  useEffect(() => {
    const backendUrl = import.meta.env.VITE_BACKEND_URL;
    if (!backendUrl) return;

    const socket = io(backendUrl, {
      transports: ['websocket'],
      reconnection: true,
    });
    socketRef.current = socket;

    socket.on('connect', () => {
      console.log('[socket] connected', socket.id);
      isSocketConnectedRef.current = true;
      socket.emit('subscribe_campaign', activeContractId);
    });

    socket.on('new_donation', (donation: {
      campaignId: string | any;
      donor: string;
      amount: string;
      ledger: number;
      txHash: string;
      timestamp: string;
    }) => {
      const incomingId = typeof donation.campaignId === 'string'
        ? donation.campaignId
        : (donation.campaignId?.contractId ? donation.campaignId.contractId() : String(donation.campaignId));

      // We only care if it belongs to the currently viewed campaign
      if (!activeContractId || activeContractId === incomingId) {
        setRecentDonations((prev) => {
          const alreadyHave = prev.some((d) => d.id === donation.txHash);
          if (alreadyHave) return prev;
          
          const newEvent: DonationEvent = {
            id: donation.txHash,
            donor: donation.donor,
            amount: parseFloat(donation.amount),
            timestamp: donation.timestamp,
          };
          
          return [newEvent, ...prev].slice(0, 50);
        });

        // Refetch the campaign state to update totalRaised and progress bar
        const targetId = activeContractId || incomingId;
        if (targetId) {
          fetchCampaignStateData(targetId).then((state) => {
            if (state) setCampaign(state);
          });
        }
      }
    });

    socket.on('disconnect', (reason) => {
      console.log('[socket] disconnected:', reason);
      isSocketConnectedRef.current = false;
    });

    const refreshOnMilestoneEvent = (evt: { campaignId?: string }) => {
      const targetId = activeContractId || evt?.campaignId;
      if (targetId && (!evt?.campaignId || evt.campaignId === targetId)) {
        setMilestoneVersion((v) => v + 1);
        fetchCampaignStateData(targetId).then((state) => {
          if (state) setCampaign(state);
        });
      }
    };

    for (const eventName of [
      'campaign_finalized',
      'milestone_submitted',
      'verdict_posted',
      'review_expired',
      'vetoed',
      'released',
      'cancelled',
      'refunded',
    ]) {
      socket.on(eventName, refreshOnMilestoneEvent);
    }

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [activeContractId]);

  const setActiveContractId = useCallback((id: string) => {
    setActiveContractIdState(id);
    localStorage.setItem('activeContractId', id);
    
    // Update URL without reloading page
    const url = new URL(window.location.href);
    if (id === CROWDFUND_CONTRACT_ID) {
      url.searchParams.delete('campaign');
    } else {
      url.searchParams.set('campaign', id);
    }
    window.history.pushState({}, '', url);

    // Hard reset state immediately to prevent visual flashing of old data
    setCampaign(null);
    setRecentDonations([]);
  }, []);

  const fetchGlobalCampaigns = useCallback(async () => {
    try {
      const PAGE = 100;
      const addresses: string[] = [];
      for (let offset = 0; ; offset += PAGE) {
        const page = await fetchAllCampaigns(offset, PAGE);
        addresses.push(...page);
        if (page.length < PAGE) break;
      }

      const metas = await Promise.all(
        addresses.map((address) => fetchCampaignMetadata(address).catch(() => null))
      );
      const campaigns: CustomCampaign[] = metas
        .filter((meta): meta is NonNullable<typeof meta> => Boolean(meta))
        .map((meta) => ({
          id: meta.address,
          title: meta.title,
          addedAt: meta.createdAt,
        }));
      setGlobalCampaigns(campaigns.sort((a, b) => b.addedAt - a.addedAt));
    } catch (e) {
      console.error("Failed to fetch global campaigns", e);
    }
  }, [fetchAllCampaigns, fetchCampaignMetadata]);

  const fetchCampaignState = useCallback(async () => {
    try {
      const state = await fetchCampaignStateData(activeContractId);
      if (state) {
        setCampaign(state);
      }
    } catch (e) {
      console.error("Failed to fetch campaign state:", e);
    }
  }, [activeContractId]);

  // Polling with scoped exponential backoff and cursor tracking
  useEffect(() => {
    let isMounted = true;
    let lastCheckedLedger = 0;
    let pollIntervalMs = 5000;
    let pollTimeoutId: ReturnType<typeof setTimeout>;

    // We capture the currently active contract ID for this specific useEffect instance
    const pollingContractId = activeContractId;

    const poll = async () => {
      if (!isMounted || isSocketConnectedRef.current) {
        if (isMounted && activeContractId === pollingContractId) {
          pollTimeoutId = setTimeout(poll, pollIntervalMs);
        }
        return;
      }

      try {
        const state = await fetchCampaignStateData(pollingContractId);
        
        // Guard against stale closure / unmounted
        if (!isMounted || activeContractId !== pollingContractId) return;

        if (state) {
          setCampaign(state);
        }

        const ledgerRes = await fetch(RPC_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestLedger' }),
        });
        const ledgerJson = ledgerRes.ok ? await ledgerRes.json() : null;
        const latestSeq = ledgerJson?.result?.sequence ? Number(ledgerJson.result.sequence) : 0;
        if (isMounted && activeContractId === pollingContractId && latestSeq > 0) {
          const currentSeq = latestSeq;
          
          let fetchedEvents: { events: DonationEvent[]; latestLedger?: number } = { events: [] };
          
          if (lastCheckedLedger === 0) {
            // Initial load: check recent ledgers to populate live activity feed
            fetchedEvents = await fetchRecentEventsData(pollingContractId, Math.max(1, currentSeq - 1000));
          } else if (currentSeq > lastCheckedLedger) {
            // Use lastCheckedLedger + 1 as pagination cursor
            fetchedEvents = await fetchRecentEventsData(pollingContractId, lastCheckedLedger + 1);
          }

          // Guard against stale closure AFTER async fetch completes
          if (isMounted && activeContractId === pollingContractId && fetchedEvents.events.length > 0) {
            setRecentDonations((prev) => {
              const combined = [...fetchedEvents.events.reverse(), ...prev];
              return combined.filter((v, i, a) => a.findIndex(t => (t.id === v.id)) === i);
            });
          }

          if (isMounted && activeContractId === pollingContractId) {
             lastCheckedLedger = currentSeq;
          }
        }

        // On successful poll, reset backoff to normal 5s interval
        pollIntervalMs = 5000;
      } catch (e) {
        console.error("Polling error (applying scoped backoff):", e);
        // Scoped backoff on read polling only: 5s -> 10s -> 20s -> max 30s
        pollIntervalMs = Math.min(pollIntervalMs * 2, 30000);
      }

      if (isMounted && activeContractId === pollingContractId) {
        pollTimeoutId = setTimeout(poll, pollIntervalMs);
      }
    };

    // Hard reset on dependency change
    setCampaign(null);
    setRecentDonations([]);
    
    poll();

    return () => {
      isMounted = false;
      clearTimeout(pollTimeoutId);
    };
  }, [activeContractId]);

  const fetchBalance = async (publicKey: string) => {
    try {
      const account = await server.loadAccount(publicKey);
      const nativeBalance = account.balances.find(b => b.asset_type === 'native');
      setBalance(nativeBalance ? nativeBalance.balance : "0");
    } catch {
      setBalance("Not Funded");
    }
  };

  const connectWallet = async () => {
    setIsConnecting(true);
    setAppError('');
    try {
      const { address } = await StellarWalletsKit.authModal();
      if (address) {
        setPubKey(address);
        localStorage.setItem('stellarPubKey', address);
        toast("Wallet connected successfully", "success");
        fetchBalance(address);
      }
    } catch (e: any) {
      console.error(e);
      const msg = e?.message?.toLowerCase() || '';
      if (msg.includes('not installed') || msg.includes('not found')) {
        setAppError("Wallet not found. Please install the required extension.");
        toast("Wallet not found", "error");
      } else {
        setAppError("Connection failed or user rejected the request.");
        toast("Connection rejected", "error");
      }
    } finally {
      setIsConnecting(false);
    }
  };

  const disconnectWallet = () => {
    setPubKey('');
    setBalance(null);
    localStorage.removeItem('stellarPubKey');
  };

  // Fetch balance on initial load if pubKey exists
  useEffect(() => {
    if (pubKey) {
      // eslint-disable-next-line react/set-state-in-effect
      fetchBalance(pubKey);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    fetchGlobalCampaigns();
  }, [fetchGlobalCampaigns]);

  const addDonationEvent = useCallback((event: DonationEvent) => {
    setRecentDonations((prev) => {
      const exists = prev.some((d) => d.id === event.id);
      if (exists) return prev;
      return [event, ...prev];
    });
  }, []);

  return (
    <StellarContext.Provider value={{
      pubKey, balance, isConnecting, appError, campaign, recentDonations, 
      activeContractId, globalCampaigns, setActiveContractId, fetchGlobalCampaigns,
      connectWallet, disconnectWallet, fetchBalance, fetchCampaignState, addDonationEvent, milestoneVersion
    }}>
      {children}
    </StellarContext.Provider>
  );
}

export function useStellar() {
  const context = useContext(StellarContext);
  if (context === undefined) {
    throw new Error('useStellar must be used within a StellarProvider');
  }
  return context;
}
