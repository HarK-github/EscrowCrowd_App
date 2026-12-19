import React, { useState, useEffect, useMemo } from 'react';
import {
  Wallet,
  Send,
  ExternalLink,
  Activity,
  Trophy,
  Clock,
  CheckCircle2,
  XCircle,
  Loader2,
  ShieldCheck,
  Zap,
  Sparkles,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useStellar } from '../context/StellarContext';
import { useCopilot } from '../context/useCopilot';
import { useCrowdfundingContract, TxStatus } from '../hooks/useCrowdfundingContract';
import { useToast } from '../components/Toast';
import { ContractInfoPanel } from '../components/ContractInfoPanel';
import { Navbar } from '../components/Navbar';
import { MilestonePanel } from '../components/MilestonePanel';
import { LaunchCampaignPanel } from '../components/CampaignModals';
import { CROWDFUND_CONTRACT_ID, TESTNET_NATIVE_SAC, getExplorerContractUrl } from '../config';

export function DashboardPage() {
  const {
    pubKey,
    balance,
    campaign,
    recentDonations,
    fetchBalance,
    fetchCampaignState,
    addDonationEvent,
    appError,
    activeContractId,
    globalCampaigns,
    milestoneVersion,
  } = useStellar();
  const {
    workspaceView,
    setWorkspaceView,
    pendingDraft,
    draftVersion,
  } = useCopilot();
  const { toast } = useToast();
  const { donate, donateGasless, isSubmitting } = useCrowdfundingContract(activeContractId);
  const navigate = useNavigate();

  const [isGaslessMode, setIsGaslessMode] = useState(false);
  const [sponsorAvailable, setSponsorAvailable] = useState(false);

  const [amount, setAmount] = useState('10');
  const [txStatus, setTxStatus] = useState<TxStatus>('idle');
  const [txMessage, setTxMessage] = useState('');
  const [txHash, setTxHash] = useState('');

  useEffect(() => {
    const backendUrl = import.meta.env.VITE_BACKEND_URL;
    if (!backendUrl) return;
    fetch(`${backendUrl}/api/sponsor-status`)
      .then((r) => r.json())
      .then((d) => setSponsorAvailable(!!d.available))
      .catch(() => setSponsorAvailable(false));
  }, []);

  useEffect(() => {
    if (!pubKey) {
      navigate('/');
    }
  }, [pubKey, navigate]);

  const activeTitle = useMemo(() => {
    if (activeContractId === CROWDFUND_CONTRACT_ID) return 'Official Campaign';
    return globalCampaigns?.find((c) => c.id === activeContractId)?.title || 'Custom Campaign';
  }, [activeContractId, globalCampaigns]);

  const myTransactions = useMemo(
    () => recentDonations.filter((d) => d.donor === pubKey),
    [recentDonations, pubKey]
  );

  const displayedDonations = recentDonations;

  const hasBadge = useMemo(
    () => recentDonations.some((d) => d.donor === pubKey && parseFloat(d.amount.toString()) >= 100),
    [recentDonations, pubKey]
  );

  const progressPercent =
    campaign && campaign.goal > 0 ? Math.min((campaign.totalRaised / campaign.goal) * 100, 100) : 0;

  const timeRemainingText = useMemo(() => {
    if (!campaign) return '48 hours left';
    // oxlint-disable-next-line react/purity
    const now = Math.floor(Date.now() / 1000);
    const diff = campaign.deadline - now;
    if (diff <= 0) return 'Campaign ended';
    if (diff < 3600) return `${Math.max(1, Math.ceil(diff / 60))} mins left`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} hours left`;
    const days = Math.floor(diff / 86400);
    const hours = Math.floor((diff % 86400) / 3600);
    if (days < 7) return `${days}d ${hours}h left`;
    if (days > 100) return '48 hours left';
    return `${days} days left`;
  }, [campaign]);

  const isUnsupportedToken = Boolean(campaign?.token && campaign.token !== TESTNET_NATIVE_SAC);

  const inlineError = useMemo(() => {
    if (isUnsupportedToken) {
      return 'Unsupported token contract — donations are blocked to protect your XLM.';
    }
    if (campaign && campaign.status !== 'active') {
      return 'Campaign has ended.';
    }
    if (!amount) return null;
    const parsedAmount = parseFloat(amount);
    if (parsedAmount <= 0) return 'Amount must be greater than 0.';
    if (!isGaslessMode) {
      if (balance === 'Not Funded' || parseFloat(balance || '0') < parsedAmount) {
        return 'Insufficient XLM balance for this transaction.';
      }
    }
    return null;
  }, [amount, balance, campaign, isGaslessMode, isUnsupportedToken]);

  const isPending =
    isSubmitting || txStatus === 'preparing' || txStatus === 'signing' || txStatus === 'confirming';

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isPending) {
        e.preventDefault();
        e.returnValue = 'Transaction is pending. Are you sure you want to leave?';
        return e.returnValue;
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isPending]);

  const handleSendTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!amount || inlineError || isPending) return;

    setTxStatus('preparing');
    setTxMessage('Preparing transaction...');
    setTxHash('');

    const statusHandler = (msg: string) => {
      setTxMessage(msg);
      if (msg.includes('sign')) setTxStatus('signing');
      else if (msg.includes('Submitting') || msg.includes('sponsor')) setTxStatus('confirming');
    };

    try {
      let hash: string;

      if (isGaslessMode) {
        try {
          hash = await donateGasless(pubKey, amount, statusHandler);
        } catch (gaslessErr: any) {
          if (gaslessErr.fallback) {
            toast('Gas sponsorship limit reached — submitting as a normal paid transaction.', 'info');
            setIsGaslessMode(false);
            hash = await donate(pubKey, amount, statusHandler);
          } else {
            throw gaslessErr;
          }
        }
      } else {
        hash = await donate(pubKey, amount, statusHandler);
      }

      const donatedAmount = parseFloat(amount);
      addDonationEvent({
        id: hash,
        donor: pubKey,
        amount: donatedAmount,
        timestamp: new Date().toISOString(),
      });
      setTxStatus('success');
      setTxMessage('Donation successful!');
      setTxHash(hash);
      fetchBalance(pubKey);
      setAmount('');
      toast(isGaslessMode ? 'Donation successful! (Gas sponsored by Accord)' : 'Donation successful!', 'success');
      fetchCampaignState();
    } catch (err: any) {
      console.error(err);
      setTxStatus('error');
      setTxMessage(err?.message || 'Transaction failed');
      toast(err?.message || 'Transaction failed', 'error');
    }
  };

  return (
    <div className="font-sans antialiased text-foreground bg-background min-h-screen flex flex-col relative">
      {isPending && (
        <div className="fixed top-0 left-0 w-full h-1 z-[9999] bg-accent/20 overflow-hidden">
          <div className="w-full h-full bg-accent animate-loading-bar rounded-r-full" />
        </div>
      )}

      {/* Seamless ambient atmospheric wash (no hard bottom edge or overflow) */}
      <div className="fixed inset-0 z-0 pointer-events-none overflow-hidden bg-[#121015]">
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse 65% 48% at 14% 0%, rgba(185, 48, 28, 0.24) 0%, rgba(185, 48, 28, 0) 72%), ' +
              'radial-gradient(ellipse 55% 42% at 86% 6%, rgba(214, 134, 48, 0.14) 0%, rgba(214, 134, 48, 0) 70%), ' +
              'radial-gradient(ellipse 80% 50% at 50% 100%, rgba(36, 26, 44, 0.35) 0%, rgba(18, 16, 21, 0) 75%)',
          }}
        />
      </div>

      <div className="z-10 relative flex-1 flex flex-col w-full">
        <Navbar />

        <main className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pt-24 pb-8 space-y-10">
          {appError && (
            <div className="p-4 rounded-xl bg-red-500/15 border border-red-400/35 text-red-200 flex items-center text-sm">
              <span>{appError}</span>
            </div>
          )}

          {isUnsupportedToken && workspaceView !== 'launch' && (
            <div
              role="alert"
              className="p-4 rounded-xl bg-red-500/15 border border-red-400/40 text-red-200 text-sm space-y-1"
            >
              <div className="font-semibold flex items-center gap-2">
                <XCircle size={15} className="shrink-0" /> Unsupported token contract
              </div>
              <p className="text-xs text-red-200/90 break-all">
                This campaign uses token <span className="font-mono">{campaign?.token}</span> instead of native testnet XLM. Do not donate — displayed amounts may not be real XLM.
              </p>
            </div>
          )}

          {workspaceView === 'launch' ? (
            <LaunchCampaignPanel
              key={draftVersion}
              initialDraft={pendingDraft}
              onCancel={() => setWorkspaceView('campaign')}
              onSuccess={() => setWorkspaceView('campaign')}
            />
          ) : (
            <>
              {/* Borderless Editorial Campaign Hero */}
              <header className="pb-8 border-b border-white/10 space-y-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2.5 text-xs text-muted-foreground">
                      <span className="uppercase tracking-[0.14em] font-semibold text-accent/90">
                        Escrow Vault
                      </span>
                      <span>·</span>
                      <a
                        href={getExplorerContractUrl(activeContractId)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-mono hover:text-accent transition-colors"
                      >
                        {activeContractId.slice(0, 8)}…{activeContractId.slice(-6)} <ExternalLink size={11} />
                      </a>
                      {campaign && (
                        <>
                          <span>·</span>
                          <span className="px-2.5 py-0.5 rounded-full bg-white/[0.07] border border-white/15 text-foreground text-[11px] font-semibold capitalize inline-flex items-center gap-1.5">
                            <span className={`w-1.5 h-1.5 rounded-full ${campaign.status === 'active' ? 'bg-accent animate-pulse' : 'bg-muted-foreground'}`} />
                            {campaign.status}
                          </span>
                        </>
                      )}
                    </div>

                    <h1 className="text-3xl sm:text-4xl font-black tracking-[-0.04em] text-foreground">
                      {activeTitle}
                    </h1>
                  </div>

                  {/* Compact Badge + Launch CTA (inline, no extra box clutter) */}
                  <div className="flex flex-wrap items-center gap-2.5">
                    <div
                      className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-white/[0.05] border border-white/10 text-xs"
                      aria-label="Your Badges"
                    >
                      <Trophy size={13} className={hasBadge ? 'text-accent' : 'text-muted-foreground'} />
                      <span className="text-muted-foreground">Your Badges:</span>
                      <strong className={hasBadge ? 'text-accent font-semibold' : 'text-foreground font-medium'}>
                        {hasBadge ? 'Top Supporter 🏅' : 'None yet'}
                      </strong>
                    </div>

                    <button
                      type="button"
                      onClick={() => setWorkspaceView('launch')}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-accent hover:bg-[#f7c96a] text-accent-foreground text-xs font-semibold transition-colors shadow-sm"
                    >
                      <Sparkles size={12} /> Launch Campaign
                    </button>
                  </div>
                </div>

                {campaign ? (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-3">
                      <div className="text-5xl sm:text-6xl font-black tracking-tight tabular-nums text-accent leading-none">
                        {progressPercent.toFixed(0)}%
                      </div>
                      <div className="text-muted-foreground font-mono text-sm sm:text-base">
                        <strong className="text-foreground text-lg sm:text-xl">{campaign.totalRaised}</strong> / {campaign.goal} XLM
                      </div>
                    </div>

                    <div className="w-full bg-white/[0.08] rounded-full h-2 overflow-hidden">
                      <div
                        className="bg-accent h-full rounded-full transition-all duration-1000 ease-out"
                        style={{ width: `${progressPercent}%` }}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground pt-1">
                      <span className="inline-flex items-center gap-1.5">
                        <Clock size={13} className="text-accent" /> Deadline: {timeRemainingText}
                      </span>
                      <span className="inline-flex items-center gap-1.5 text-foreground/90">
                        <ShieldCheck size={14} className="text-accent" /> All-or-Nothing Escrow Vault ·{' '}
                        <span className="text-muted-foreground hidden sm:inline">Funds locked on-chain until goal is reached</span>
                      </span>
                    </div>
                  </div>
                ) : (
                  <div className="animate-pulse flex flex-col gap-3">
                    <div className="h-12 w-28 bg-white/10 rounded-lg" />
                    <div className="h-2.5 w-full bg-white/10 rounded-full" />
                  </div>
                )}
              </header>

              {/* Editorial Two-Column Workspace */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-start">
                {/* Left Column: Milestones + Open Activity Feed */}
                <div className="lg:col-span-7 flex flex-col gap-10 order-2 lg:order-1">
                  {campaign && (campaign.milestoneCount ?? 0) > 0 && (
                    <MilestonePanel
                      contractId={activeContractId}
                      pubKey={pubKey}
                      campaign={campaign}
                      useSponsor={isGaslessMode && sponsorAvailable}
                      onRefresh={fetchCampaignState}
                      refreshKey={milestoneVersion}
                    />
                  )}

                  {/* Activity Feed (de-boxed hairline list) */}
                  <section className="space-y-4">
                    <div className="flex justify-between items-center pb-3 border-b border-white/10">
                      <div>
                        <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-[0.14em] flex items-center gap-2">
                          <Activity size={14} className="text-accent" /> Activity Feed
                        </h2>
                        <p className="text-xs text-muted-foreground mt-0.5">Recent contributions to this campaign</p>
                      </div>
                      {campaign?.status === 'active' && (
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-accent shrink-0">
                          <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />
                          Live
                        </div>
                      )}
                    </div>

                    <div className="max-h-[300px] overflow-y-auto pr-1 divide-y divide-white/10">
                      {!campaign ? (
                        <div className="flex flex-col gap-3 py-2">
                          {[1, 2, 3].map((i) => (
                            <div key={i} className="h-10 bg-white/10 rounded-lg animate-pulse w-full" />
                          ))}
                        </div>
                      ) : displayedDonations.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-10 text-muted-foreground text-sm">
                          <Activity size={26} className="mb-2 opacity-55" />
                          <p>No recent contributions.</p>
                        </div>
                      ) : (
                        displayedDonations.map((event) => {
                          const timeAgo = Math.floor((new Date().getTime() - new Date(event.timestamp).getTime()) / 60000);
                          const isTopSupporter = parseFloat(event.amount.toString()) >= 100;

                          return (
                            <div
                              key={event.id}
                              className="py-3 flex items-center justify-between text-xs sm:text-sm"
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <div className="w-7 h-7 rounded-full bg-white/[0.07] flex items-center justify-center font-mono text-[11px] text-accent shrink-0 border border-white/10">
                                  {event.donor.slice(0, 2)}
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                                  <span className="font-mono text-foreground truncate">
                                    {event.donor.slice(0, 5)}...{event.donor.slice(-4)}
                                  </span>
                                  <span className="text-muted-foreground text-xs hidden sm:inline">donated</span>
                                  <strong className="text-accent font-mono text-xs">
                                    {event.amount} XLM
                                  </strong>
                                  {isTopSupporter && <span title="Top Supporter Badge Earned">🏅</span>}
                                </div>
                              </div>
                              <span className="text-xs text-muted-foreground shrink-0 ml-2">
                                {timeAgo < 1 ? 'Just now' : `${timeAgo}m ago`}
                              </span>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </section>
                </div>

                {/* Right Column: One Elevated Donation Card + Hairline My Transactions */}
                <div className="lg:col-span-5 flex flex-col gap-8 order-1 lg:order-2">
                  <div className="p-6 border border-white/15 rounded-2xl bg-[#1b1720]/90 relative overflow-hidden shadow-xl">
                    <div className="absolute top-0 inset-x-0 h-0.5 bg-gradient-to-r from-accent via-accent/40 to-transparent" />
                    <h2 className="text-base font-bold tracking-tight mb-4 flex items-center gap-2 text-foreground">
                      <Send size={16} className="text-accent" />{' '}
                      {isUnsupportedToken
                        ? 'Donations disabled'
                        : campaign && campaign.status !== 'active'
                        ? 'Donations closed'
                        : 'Make a Donation'}
                    </h2>

                    {isUnsupportedToken ? (
                      <p className="text-sm text-red-200/90">
                        This campaign does not use native testnet XLM ({TESTNET_NATIVE_SAC.slice(0, 6)}…{TESTNET_NATIVE_SAC.slice(-4)}). Donations are blocked to prevent losing XLM.
                      </p>
                    ) : campaign && campaign.status !== 'active' ? (
                      <p className="text-sm text-muted-foreground">
                        This campaign is {campaign.status} and no longer accepts donations.
                        {campaign.status === 'failed' || campaign.status === 'cancelled'
                          ? ' Backers can claim a refund from the milestones section.'
                          : ''}
                      </p>
                    ) : (
                    <form onSubmit={handleSendTransaction} className="flex flex-col gap-4">
                      <div className="relative flex items-center border border-white/20 bg-[#121016] rounded-xl overflow-hidden focus-within:border-accent transition-colors">
                        <input
                          type="number"
                          step="1"
                          min="1"
                          placeholder="10"
                          value={amount}
                          onChange={(e) => {
                            if (Number(e.target.value) >= 0 || e.target.value === '') {
                              setAmount(e.target.value);
                              setTxStatus('idle');
                            }
                          }}
                          required
                          disabled={txStatus === 'loading' || (campaign && campaign.status !== 'active')}
                          className="w-full bg-transparent px-4 py-3 text-lg text-foreground font-mono placeholder:text-white/35 focus:outline-none disabled:opacity-50"
                        />
                        <div className="pr-4 font-mono text-muted-foreground font-semibold text-sm">XLM</div>
                      </div>

                      <div className="flex items-center gap-1.5 flex-wrap">
                        {[5, 10, 25, 50, 100].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            disabled={campaign && campaign.status !== 'active'}
                            onClick={() => {
                              setAmount(preset.toString());
                              setTxStatus('idle');
                            }}
                            className={`px-2.5 py-1 rounded-lg text-xs font-mono font-medium transition-colors border disabled:opacity-50 disabled:cursor-not-allowed ${
                              amount === preset.toString()
                                ? 'bg-accent text-accent-foreground border-accent font-semibold'
                                : 'bg-white/[0.06] hover:bg-white/[0.12] text-foreground border-white/10'
                            }`}
                          >
                            {preset} XLM{preset === 100 ? ' 🏅' : ''}
                          </button>
                        ))}
                      </div>

                      {inlineError && (amount !== '' || (campaign && campaign.status !== 'active')) && txStatus === 'idle' && (
                        <div className="text-red-300 text-xs sm:text-sm flex items-center gap-1.5">
                          <XCircle size={14} className="shrink-0" /> <span>{inlineError}</span>
                        </div>
                      )}

                      {sponsorAvailable && (
                        <button
                          type="button"
                          disabled={isPending || (campaign && campaign.status !== 'active')}
                          onClick={() => setIsGaslessMode((v) => !v)}
                          className={`w-full py-2.5 px-3.5 rounded-xl border flex items-center justify-between transition-all text-left disabled:opacity-45 disabled:cursor-not-allowed ${
                            isGaslessMode
                              ? 'bg-accent/15 border-accent text-foreground'
                              : 'bg-white/[0.03] border-white/12 text-foreground hover:border-accent/50'
                          }`}
                          title={isGaslessMode ? 'Click to pay network fees yourself' : 'Let Accord sponsor your Soroban gas fee'}
                        >
                          <div className="flex items-center gap-2.5">
                            <Zap size={16} className={isGaslessMode ? 'text-accent' : 'text-muted-foreground'} />
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-semibold">
                                  {isGaslessMode ? 'Gas Sponsored Mode Enabled' : 'Sponsor My Gas Fee'}
                                </span>
                                <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full bg-accent/20 text-accent">
                                  {isGaslessMode ? 'Active' : 'Zero Fee'}
                                </span>
                              </div>
                              <p className="text-[11px] text-muted-foreground">
                                {isGaslessMode ? 'Accord pays your Stellar transaction fee' : 'Click to donate without paying fees'}
                              </p>
                            </div>
                          </div>
                          <CheckCircle2 size={15} className={isGaslessMode ? 'text-accent' : 'text-white/25'} />
                        </button>
                      )}

                      <button
                        type="submit"
                        disabled={isPending || !!inlineError || !amount}
                        className={`w-full py-3.5 rounded-xl text-sm sm:text-base font-semibold transition-all flex justify-center items-center gap-2 disabled:opacity-45 ${
                          txStatus === 'success'
                            ? 'bg-emerald-500 text-black'
                            : txStatus === 'error'
                            ? 'bg-rose-500 text-white'
                            : 'bg-accent hover:bg-[#f7c96a] text-accent-foreground'
                        }`}
                      >
                        {isPending ? (
                          <>
                            <Loader2 size={17} className="animate-spin shrink-0" />
                            <span className="truncate">{txMessage}</span>
                          </>
                        ) : txStatus === 'success' ? (
                          <>
                            <CheckCircle2 size={17} className="shrink-0" /> Donation Successful
                          </>
                        ) : txStatus === 'error' ? (
                          <>
                            <XCircle size={17} className="shrink-0" /> Retry Donation
                          </>
                        ) : isGaslessMode ? (
                          <>
                            <Zap size={16} className="shrink-0" /> Donate Now (Gas Sponsored)
                          </>
                        ) : (
                          'Donate Now'
                        )}
                      </button>

                      {txStatus === 'error' && (
                        <div className="text-red-300 text-xs text-center bg-red-500/15 p-2.5 rounded-lg border border-red-400/35 break-words">
                          {txMessage}
                        </div>
                      )}

                      {txStatus === 'success' && txHash && (
                        <div className="text-center">
                          <a
                            href={`https://stellar.expert/explorer/testnet/tx/${txHash}`}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs text-muted-foreground hover:text-accent underline inline-flex items-center gap-1"
                          >
                            View transaction on Stellar Expert <ExternalLink size={10} />
                          </a>
                        </div>
                      )}
                    </form>
                    )}
                  </div>

                  {/* My Transactions (de-boxed hairline list) */}
                  <section className="space-y-3">
                    <div className="pb-2.5 border-b border-white/10">
                      <h2 className="text-xs font-semibold text-muted-foreground uppercase tracking-[0.14em] flex items-center gap-2">
                        <Wallet size={14} className="text-accent" /> My Transactions
                      </h2>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Contributions sent from your connected wallet
                      </p>
                    </div>

                    <div className="max-h-[260px] overflow-y-auto pr-1 divide-y divide-white/10">
                      {!campaign ? (
                        <div className="flex flex-col gap-2.5 py-2">
                          {[1, 2].map((i) => (
                            <div key={i} className="h-10 bg-white/10 rounded-lg animate-pulse w-full" />
                          ))}
                        </div>
                      ) : myTransactions.length === 0 ? (
                        <div className="py-8 text-center text-muted-foreground text-sm">
                          <p>No transactions yet.</p>
                        </div>
                      ) : (
                        myTransactions.map((event) => {
                          const timeAgo = Math.floor((new Date().getTime() - new Date(event.timestamp).getTime()) / 60000);
                          return (
                            <div
                              key={event.id}
                              className="py-3 flex items-center justify-between gap-3"
                            >
                              <div className="space-y-0.5 min-w-0">
                                <div className="text-accent font-mono text-sm font-semibold">
                                  {event.amount} XLM
                                </div>
                                <div className="text-xs text-muted-foreground font-mono truncate">
                                  Tx ID: {event.id.slice(0, 12)}...
                                </div>
                              </div>
                              <span className="text-xs text-muted-foreground shrink-0">
                                {timeAgo < 1 ? 'Just now' : `${timeAgo}m ago`}
                              </span>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </section>
                </div>
              </div>
            </>
          )}

          {/* Contract Transparency Panel */}
          <div className="pb-20">
            <ContractInfoPanel defaultExpanded={false} className="max-w-none" />
          </div>
        </main>
      </div>
    </div>
  );
}
