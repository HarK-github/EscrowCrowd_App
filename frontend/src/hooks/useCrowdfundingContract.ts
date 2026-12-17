import { useState, useCallback } from 'react';
import {
  Contract,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  Account,
  Keypair,
  xdr,
} from '@stellar/stellar-sdk';
import { StellarWalletsKit } from '@creit.tech/stellar-wallets-kit';
import {
  NETWORK_PASSPHRASE,
  rpcServer,
  server,
  TESTNET_NATIVE_SAC,
  FACTORY_CONTRACT_ID,
  BACKEND_URL,
  getIpfsViewUrl,
} from '../config';

export type TxStatus = 'idle' | 'preparing' | 'signing' | 'confirming' | 'success' | 'error';

export interface CampaignState {
  creator: string;
  deadline: number;
  goal: number;
  status: string;
  token: string;
  totalRaised: number;
  released?: number;
  phase?: number;
  milestoneCount?: number;
  vetoWindowSecs?: number;
  metaCid?: string;
}

export interface MilestoneItem {
  idx: number;
  amountBps: number;
  due: number;
  status: number; // 0:Pending, 1:Submitted, 2:Rejected, 3:Approved, 4:Vetoed, 5:Released
  evidenceCid: string | null;
  reportCid: string | null;
  reviewDeadline: number;
  windowEnd: number;
  round: number;
  vetoWeight: number; // in XLM
  resubmitsAfterVeto: number;
}

export interface CampaignMetadataJson {
  title: string;
  description: string;
  milestones: Array<{
    title: string;
    amount_bps: number;
    due: number;
    checklist: string[];
  }>;
}

export interface DonationEvent {
  id: string;
  donor: string;
  amount: number;
  timestamp: string;
}

export interface CampaignSummary {
  address: string;
  creator: string;
  title: string;
  metaCid: string;
  milestoneCount: number;
  createdAt: number;
}

export const PHASE_LABELS: Record<number, string> = {
  0: 'Funding',
  1: 'Active',
  2: 'Completed',
  3: 'Cancelled',
  4: 'Failed',
};

export const MS_STATUS_LABELS: Record<number, string> = {
  0: 'Pending',
  1: 'Submitted',
  2: 'Rejected',
  3: 'Approved',
  4: 'Vetoed',
  5: 'Released',
};

export const dummyAccount = (): Account => new Account(Keypair.random().publicKey(), '0');

export const pollTransactionConfirmation = async (
  rpcSrv: typeof rpcServer,
  txHash: string,
  maxAttempts: number = 30
): Promise<void> => {
  let status = await rpcSrv.getTransaction(txHash);
  let attempts = 0;
  while (status.status === 'NOT_FOUND' && attempts < maxAttempts) {
    await new Promise((r) => setTimeout(r, 2000));
    status = await rpcSrv.getTransaction(txHash);
    attempts++;
  }
  if (status.status !== 'SUCCESS') {
    throw new Error(`Transaction failed: ${status.status}`);
  }
};

function mapPhaseToStatus(phase: number): string {
  switch (phase) {
    case 0:
      return 'active'; // Funding open
    case 1:
      return 'milestones'; // Active milestone execution
    case 2:
      return 'completed';
    case 3:
      return 'cancelled';
    case 4:
      return 'failed';
    default:
      return 'active';
  }
}

export const fetchCampaignStateData = async (contractId: string): Promise<CampaignState | null> => {
  try {
    const contract = new Contract(contractId);
    const tx = new TransactionBuilder(dummyAccount(), {
      fee: '100',
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(contract.call('get_campaign_state'))
      .setTimeout(30)
      .build();

    const response = await rpcServer.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(response)) {
      console.error('Simulation error:', response.error);
      return null;
    }
    if (rpc.Api.isSimulationSuccess(response)) {
      const state = scValToNative(response.result!.retval);
      const hasPhase = state.phase !== undefined;
      const phaseNum = hasPhase ? Number(state.phase) : undefined;

      return {
        creator: state.creator,
        deadline: Number(state.deadline),
        goal: Number(state.goal) / 10_000_000,
        status: hasPhase ? mapPhaseToStatus(phaseNum!) : state.status,
        token: state.token,
        totalRaised: Number(state.total_raised) / 10_000_000,
        released: state.released !== undefined ? Number(state.released) / 10_000_000 : undefined,
        phase: phaseNum,
        milestoneCount:
          state.milestone_count !== undefined ? Number(state.milestone_count) : undefined,
        vetoWindowSecs:
          state.veto_window_secs !== undefined ? Number(state.veto_window_secs) : undefined,
        metaCid: state.meta_cid,
      };
    }
    return null;
  } catch (e) {
    console.error('Failed to fetch campaign state:', e);
    return null;
  }
};

export const fetchCampaignMilestones = async (
  contractId: string,
  count: number
): Promise<MilestoneItem[]> => {
  const items: MilestoneItem[] = [];
  let contract: Contract;
  try {
    contract = new Contract(contractId);
  } catch {
    return items;
  }

  for (let idx = 0; idx < count; idx++) {
    try {
      const stateTx = new TransactionBuilder(dummyAccount(), {
        fee: '100',
        networkPassphrase: NETWORK_PASSPHRASE,
      })
        .addOperation(contract.call('get_milestone', nativeToScVal(idx, { type: 'u32' })))
        .setTimeout(30)
        .build();

      const specTx = new TransactionBuilder(dummyAccount(), {
        fee: '100',
        networkPassphrase: NETWORK_PASSPHRASE,
      })
        .addOperation(contract.call('get_milestone_spec', nativeToScVal(idx, { type: 'u32' })))
        .setTimeout(30)
        .build();

      const [stateRes, specRes] = await Promise.all([
        rpcServer.simulateTransaction(stateTx),
        rpcServer.simulateTransaction(specTx),
      ]);

      if (rpc.Api.isSimulationSuccess(stateRes) && rpc.Api.isSimulationSuccess(specRes)) {
        const ms = scValToNative(stateRes.result!.retval);
        const spec = scValToNative(specRes.result!.retval);
        items.push({
          idx,
          amountBps: Number(spec.amount_bps),
          due: Number(spec.due),
          status: Number(ms.status),
          evidenceCid: ms.evidence_cid ?? null,
          reportCid: ms.report_cid ?? null,
          reviewDeadline: Number(ms.review_deadline),
          windowEnd: Number(ms.window_end),
          round: Number(ms.round),
          vetoWeight: Number(ms.veto_weight) / 10_000_000,
          resubmitsAfterVeto: Number(ms.resubmits_after_veto),
        });
      }
    } catch (err) {
      console.error(`Failed to fetch milestone ${idx}:`, err);
    }
  }

  return items;
};

export const fetchDonorContribution = async (contractId: string, donor: string): Promise<number> => {
  if (!donor) return 0;
  try {
    const contract = new Contract(contractId);
    const tx = new TransactionBuilder(dummyAccount(), {
      fee: '100',
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(contract.call('get_donation', nativeToScVal(donor, { type: 'address' })))
      .setTimeout(30)
      .build();
    const res = await rpcServer.simulateTransaction(tx);
    if (rpc.Api.isSimulationSuccess(res)) {
      return Number(scValToNative(res.result!.retval)) / 10_000_000;
    }
    return 0;
  } catch {
    return 0;
  }
};

export const fetchCampaignMetadataJson = async (
  metaCid?: string
): Promise<CampaignMetadataJson | null> => {
  if (!metaCid) return null;
  try {
    const res = await fetch(getIpfsViewUrl(metaCid));
    if (!res.ok) return null;
    return (await res.json()) as CampaignMetadataJson;
  } catch {
    return null;
  }
};

export const fetchContractBalance = async (contractId: string): Promise<number> => {
  try {
    const tokenContract = new Contract(TESTNET_NATIVE_SAC);
    const tx = new TransactionBuilder(dummyAccount(), {
      fee: '100',
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(tokenContract.call('balance', nativeToScVal(contractId, { type: 'address' })))
      .setTimeout(30)
      .build();

    const response = await rpcServer.simulateTransaction(tx);
    if (rpc.Api.isSimulationSuccess(response)) {
      const balanceStroops = scValToNative(response.result!.retval);
      return Number(balanceStroops) / 10_000_000;
    }
    return 0;
  } catch (e) {
    console.error('Failed to fetch contract balance:', e);
    return 0;
  }
};

export const fetchRecentEventsData = async (
  contractId: string,
  startLedger: number
): Promise<{ events: DonationEvent[]; latestLedger?: number }> => {
  try {
    const eventsRes = await rpcServer.getEvents({
      startLedger,
      filters: [{ type: 'contract', contractIds: [contractId] }],
      limit: 100,
    });

    if (eventsRes && eventsRes.events) {
      const parsedEvents = eventsRes.events
        .filter((e) => e.type === 'contract' && e.inSuccessfulContractCall !== false)
        .map((e) => {
          try {
            const topic0 = scValToNative(e.topic[0]);
            if (topic0 === 'donate') {
              const donor = scValToNative(e.topic[1]);
              const amountStroops = scValToNative(e.value);
              const amount = Number(amountStroops) / 10_000_000;
              return {
                id: e.txHash,
                donor: donor.toString(),
                amount,
                timestamp: e.ledgerClosedAt,
              };
            }
          } catch (err) {
            console.error('Error parsing event', err);
          }
          return null;
        })
        .filter(Boolean) as DonationEvent[];

      return { events: parsedEvents, latestLedger: eventsRes.latestLedger };
    }
    return { events: [] };
  } catch (e) {
    console.error('Failed to fetch events:', e);
    return { events: [] };
  }
};

/**
 * Universal helper to build, simulate, sign, and submit a Soroban transaction
 * (optionally via the backend fee sponsor).
 */
export async function submitTransaction(
  pubKey: string,
  operation: xdr.Operation,
  options?: {
    fee?: string;
    timeout?: number;
    pollAttempts?: number;
    useSponsor?: boolean;
    onStatusChange?: (msg: string) => void;
  }
): Promise<{ txHash: string; simResult: any }> {
  const onStatusChange = options?.onStatusChange;
  const sourceAccount = await server.loadAccount(pubKey);
  let transaction = new TransactionBuilder(sourceAccount, {
    fee: options?.fee || '100',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(options?.useSponsor ? 4 * 60 : options?.timeout || 60)
    .build();

  const simRes = await rpcServer.simulateTransaction(transaction);

  if (rpc.Api.isSimulationError(simRes)) {
    throw new Error(
      typeof simRes.error === 'string' ? simRes.error : JSON.stringify(simRes.error)
    );
  }

  if (!rpc.Api.isSimulationSuccess(simRes)) {
    throw new Error('Transaction simulation failed or rejected by contract.');
  }

  transaction = rpc.assembleTransaction(transaction, simRes).build();

  if (onStatusChange) onStatusChange('Please sign in your wallet...');
  const signResponse = await StellarWalletsKit.signTransaction(transaction.toXdr(), {
    networkPassphrase: NETWORK_PASSPHRASE,
  });

  if (!signResponse?.signedTxXdr) {
    throw new Error('Failed to sign transaction or transaction was rejected by user.');
  }

  if (options?.useSponsor && BACKEND_URL) {
    if (onStatusChange) onStatusChange('Submitting via gas sponsor...');
    const relayRes = await fetch(`${BACKEND_URL}/api/sponsor-tx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ innerTxXdr: signResponse.signedTxXdr, userAddress: pubKey }),
    });
    const relayData = await relayRes.json();
    if (!relayRes.ok) {
      const err: any = new Error(relayData.error || 'Sponsorship failed.');
      err.fallback = relayData.fallback ?? false;
      err.status = relayRes.status;
      throw err;
    }
    return { txHash: relayData.txHash as string, simResult: simRes.result?.retval };
  }

  if (onStatusChange) onStatusChange('Submitting to network...');
  const signedTx = TransactionBuilder.fromXdr(signResponse.signedTxXdr, NETWORK_PASSPHRASE);
  const sendRes = await rpcServer.sendTransaction(signedTx as any);

  if (sendRes.status === 'ERROR') {
    throw new Error('Transaction submission failed on the network.');
  }

  if (onStatusChange) onStatusChange('Waiting for network confirmation...');
  await pollTransactionConfirmation(rpcServer, sendRes.hash, options?.pollAttempts || 20);

  return { txHash: sendRes.hash, simResult: simRes.result?.retval };
}

export const useCrowdfundingContract = (activeContractId: string) => {
  const [isSubmitting, setIsSubmitting] = useState(false);

  const runOp = useCallback(
    async (
      pubKey: string,
      operation: xdr.Operation,
      useSponsor = false,
      onStatusChange?: (msg: string) => void
    ) => {
      setIsSubmitting(true);
      try {
        const { txHash } = await submitTransaction(pubKey, operation, {
          useSponsor,
          onStatusChange,
        });
        return txHash;
      } finally {
        setIsSubmitting(false);
      }
    },
    []
  );

  const donate = useCallback(
    async (pubKey: string, amountStr: string, onStatusChange?: (msg: string) => void) => {
      const parsedAmount = parseFloat(amountStr);
      if (isNaN(parsedAmount) || parsedAmount <= 0) {
        throw new Error('Donation amount must be greater than 0 XLM.');
      }
      if (onStatusChange) onStatusChange('Preparing transaction...');
      const contract = new Contract(activeContractId);
      const amountStroops = Math.floor(parsedAmount * 10_000_000).toString();
      const operation = contract.call(
        'donate',
        nativeToScVal(pubKey, { type: 'address' }),
        nativeToScVal(amountStroops, { type: 'i128' })
      );
      return runOp(pubKey, operation, false, onStatusChange);
    },
    [activeContractId, runOp]
  );

  const donateGasless = useCallback(
    async (pubKey: string, amountStr: string, onStatusChange?: (msg: string) => void) => {
      const parsedAmount = parseFloat(amountStr);
      if (isNaN(parsedAmount) || parsedAmount <= 0) {
        throw new Error('Donation amount must be greater than 0 XLM.');
      }
      if (!BACKEND_URL) throw new Error('Backend URL not configured (VITE_BACKEND_URL).');
      if (onStatusChange) onStatusChange('Preparing transaction...');
      const contract = new Contract(activeContractId);
      const amountStroops = Math.floor(parsedAmount * 10_000_000).toString();
      const operation = contract.call(
        'donate',
        nativeToScVal(pubKey, { type: 'address' }),
        nativeToScVal(amountStroops, { type: 'i128' })
      );
      return runOp(pubKey, operation, true, onStatusChange);
    },
    [activeContractId, runOp]
  );

  const finalizeCampaign = useCallback(
    (pubKey: string, useSponsor = false, onStatusChange?: (msg: string) => void) => {
      const contract = new Contract(activeContractId);
      return runOp(pubKey, contract.call('finalize'), useSponsor, onStatusChange);
    },
    [activeContractId, runOp]
  );

  const submitMilestone = useCallback(
    (
      pubKey: string,
      idx: number,
      evidenceCid: string,
      useSponsor = false,
      onStatusChange?: (msg: string) => void
    ) => {
      const contract = new Contract(activeContractId);
      const op = contract.call(
        'submit_milestone',
        nativeToScVal(pubKey, { type: 'address' }),
        nativeToScVal(idx, { type: 'u32' }),
        nativeToScVal(evidenceCid, { type: 'string' })
      );
      return runOp(pubKey, op, useSponsor, onStatusChange);
    },
    [activeContractId, runOp]
  );

  const vetoMilestone = useCallback(
    (pubKey: string, idx: number, useSponsor = false, onStatusChange?: (msg: string) => void) => {
      const contract = new Contract(activeContractId);
      const op = contract.call(
        'veto',
        nativeToScVal(pubKey, { type: 'address' }),
        nativeToScVal(idx, { type: 'u32' })
      );
      return runOp(pubKey, op, useSponsor, onStatusChange);
    },
    [activeContractId, runOp]
  );

  const releaseMilestone = useCallback(
    (pubKey: string, idx: number, useSponsor = false, onStatusChange?: (msg: string) => void) => {
      const contract = new Contract(activeContractId);
      const op = contract.call('release', nativeToScVal(idx, { type: 'u32' }));
      return runOp(pubKey, op, useSponsor, onStatusChange);
    },
    [activeContractId, runOp]
  );

  const claimRefund = useCallback(
    (pubKey: string, useSponsor = false, onStatusChange?: (msg: string) => void) => {
      const contract = new Contract(activeContractId);
      const op = contract.call('refund', nativeToScVal(pubKey, { type: 'address' }));
      return runOp(pubKey, op, useSponsor, onStatusChange);
    },
    [activeContractId, runOp]
  );

  const withdraw = useCallback(
    async (pubKey: string, onStatusChange?: (msg: string) => void) => {
      const contract = new Contract(activeContractId);
      const op = contract.call('withdraw', nativeToScVal(pubKey, { type: 'address' }));
      return runOp(pubKey, op, false, onStatusChange);
    },
    [activeContractId, runOp]
  );

  return {
    donate,
    donateGasless,
    finalizeCampaign,
    submitMilestone,
    vetoMilestone,
    releaseMilestone,
    claimRefund,
    withdraw,
    isSubmitting,
    fetchCampaignState: fetchCampaignStateData,
    fetchContractBalance,
    fetchRecentEvents: fetchRecentEventsData,
  };
};

export interface CreateCampaignParams {
  title: string;
  description: string;
  goalXlm: number;
  durationMinutes: number;
  vetoWindowSecs: number;
  verifierAddress: string;
  milestones: Array<{
    title: string;
    amountBps: number;
    dueOffsetMinutes: number;
    checklist: string[];
  }>;
}

export function useFactoryContract() {
  const [isSubmitting, setIsSubmitting] = useState(false);

  const fetchAllCampaigns = useCallback(
    async (offset: number = 0, limit: number = 100): Promise<string[]> => {
      try {
        const contract = new Contract(FACTORY_CONTRACT_ID);
        const tx = new TransactionBuilder(dummyAccount(), {
          fee: '100',
          networkPassphrase: NETWORK_PASSPHRASE,
        })
          .addOperation(
            contract.call(
              'get_all_campaigns',
              nativeToScVal(offset, { type: 'u32' }),
              nativeToScVal(limit, { type: 'u32' })
            )
          )
          .setTimeout(30)
          .build();

        const response = await rpcServer.simulateTransaction(tx);
        if (rpc.Api.isSimulationSuccess(response)) {
          return scValToNative(response.result!.retval) as string[];
        }
        return [];
      } catch (e) {
        console.error('Failed to fetch campaigns from registry:', e);
        return [];
      }
    },
    []
  );

  const fetchCampaignMetadata = useCallback(
    async (address: string): Promise<CampaignSummary | null> => {
      try {
        const contract = new Contract(FACTORY_CONTRACT_ID);
        const tx = new TransactionBuilder(dummyAccount(), {
          fee: '100',
          networkPassphrase: NETWORK_PASSPHRASE,
        })
          .addOperation(
            contract.call('get_campaign_metadata', nativeToScVal(address, { type: 'address' }))
          )
          .setTimeout(30)
          .build();

        const response = await rpcServer.simulateTransaction(tx);
        if (rpc.Api.isSimulationSuccess(response)) {
          const result = scValToNative(response.result!.retval);
          const metaCid = result.meta_cid || '';
          let title = result.title || '';
          if (!title && metaCid) {
            const metaJson = await fetchCampaignMetadataJson(metaCid);
            if (metaJson?.title) title = metaJson.title;
          }
          if (!title) {
            title = `Campaign ${address.slice(0, 6)}...`;
          }
          return {
            address,
            creator: result.creator,
            title,
            metaCid,
            milestoneCount: Number(result.milestone_count || 0),
            createdAt: Number(result.created_at) * 1000,
          };
        }
        return null;
      } catch (e) {
        console.error(`Failed to fetch metadata for ${address}:`, e);
        return null;
      }
    },
    []
  );

  const createCampaign = useCallback(
    async (
      pubKey: string,
      params: CreateCampaignParams,
      onStatusChange?: (status: string) => void
    ): Promise<string> => {
      setIsSubmitting(true);
      try {
        const goalStroops = BigInt(Math.floor(params.goalXlm * 10_000_000));
        const nowSec = Math.floor(Date.now() / 1000);
        const deadlineSec = nowSec + Math.max(30, params.durationMinutes * 60);

        let runningDue = deadlineSec;
        const milestoneSpecs = params.milestones.map((m) => {
          runningDue += Math.max(60, m.dueOffsetMinutes * 60);
          return {
            title: m.title,
            amount_bps: m.amountBps,
            due: runningDue,
            checklist: m.checklist,
          };
        });

        let metaCid = 'bafybeiphase2localmeta0000000000000000000000000000000000001';
        if (BACKEND_URL) {
          if (onStatusChange) onStatusChange('Pinning campaign checklist to IPFS...');
          const res = await fetch(`${BACKEND_URL}/api/upload/manifest`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              title: params.title,
              description: params.description,
              milestones: milestoneSpecs,
            }),
          });
          const data = await res.json();
          if (!res.ok) {
            throw new Error(data.error || 'Failed to pin campaign metadata.');
          }
          metaCid = data.cid;
        }

        if (onStatusChange) onStatusChange('Deploying & registering via Factory...');
        const factory = new Contract(FACTORY_CONTRACT_ID);

        const milestonesScVal = xdr.ScVal.scvVec(
          milestoneSpecs.map((m) =>
            xdr.ScVal.scvMap([
              new xdr.ScMapEntry({
                key: xdr.ScVal.scvSymbol('amount_bps'),
                val: nativeToScVal(m.amount_bps, { type: 'u32' }),
              }),
              new xdr.ScMapEntry({
                key: xdr.ScVal.scvSymbol('due'),
                val: nativeToScVal(m.due, { type: 'u64' }),
              }),
            ])
          )
        );

        const verifiersScVal = xdr.ScVal.scvVec([
          nativeToScVal(params.verifierAddress, { type: 'address' }),
        ]);

        const op = factory.call(
          'create_campaign',
          nativeToScVal(pubKey, { type: 'address' }),
          nativeToScVal(TESTNET_NATIVE_SAC, { type: 'address' }),
          nativeToScVal(goalStroops, { type: 'i128' }),
          nativeToScVal(deadlineSec, { type: 'u64' }),
          milestonesScVal,
          verifiersScVal,
          nativeToScVal(params.vetoWindowSecs, { type: 'u64' }),
          nativeToScVal(metaCid, { type: 'string' })
        );

        const { simResult } = await submitTransaction(pubKey, op, {
          fee: '1000000',
          timeout: 120,
          pollAttempts: 30,
          onStatusChange,
        });

        const contractId = scValToNative(simResult) as string;
        if (!contractId) throw new Error('Factory did not return deployed contract ID');
        return contractId;
      } finally {
        setIsSubmitting(false);
      }
    },
    []
  );

  return {
    fetchAllCampaigns,
    fetchCampaignMetadata,
    createCampaign,
    isSubmitting,
  };
}
