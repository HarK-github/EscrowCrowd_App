// agent/keepers.js
// Time-based & refund keeper worker (ARCHITECTURE §5.2):
// Periodically checks factory campaigns and executes finalize, expire_review,
// release, cancel_overdue, and refund(donor) via the backend fee sponsor.
import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import IORedis from 'ioredis';
import { Keypair, nativeToScVal } from '@stellar/stellar-sdk';
import {
  getBackendUrl,
  getCampaignState,
  getMilestone,
  getMilestoneSpec,
  listFactoryCampaigns,
  signAndSponsorTx,
} from './lib/stellar.js';

/**
 * Pure scheduler deciding which keeper contract calls are currently due for one campaign.
 */
export function evaluateCampaignActions({ campaignId, state, milestones, donors = [], nowSec }) {
  const actions = [];
  const phase = Number(state.phase);

  // 1. Funding -> Active / Failed once deadline passes
  if (phase === 0 && nowSec >= Number(state.deadline)) {
    actions.push({ campaignId, fn: 'finalize', args: [] });
    return actions;
  }

  // 2. Active milestone checks
  if (phase === 1) {
    for (const ms of milestones) {
      const idx = ms.idx;
      const status = Number(ms.status);

      if (status === 1 && nowSec > Number(ms.review_deadline)) {
        actions.push({ campaignId, fn: 'expire_review', args: [idx] });
      } else if (status === 3 && nowSec >= Number(ms.window_end)) {
        actions.push({ campaignId, fn: 'release', args: [idx] });
      } else if (
        (status === 4 && Number(ms.resubmits_after_veto) === 1) ||
        ((status === 0 || status === 2 || status === 4) && nowSec > Number(ms.due))
      ) {
        actions.push({ campaignId, fn: 'cancel_overdue', args: [idx] });
      }
    }
    return actions;
  }

  // 3. Failed (4) or Cancelled (3) -> refund every donor
  if (phase === 3 || phase === 4) {
    for (const donor of donors) {
      actions.push({ campaignId, fn: 'refund', args: [donor] });
    }
  }

  return actions;
}

function getKeeperKeypair() {
  const secret = process.env.KEEPER_SECRET_KEY || process.env.SPONSOR_SECRET_KEY;
  if (!secret) {
    throw new Error('KEEPER_SECRET_KEY or SPONSOR_SECRET_KEY is required for keepers.');
  }
  return Keypair.fromSecret(secret);
}

function buildKeeperScArgs(fn, args) {
  if (fn === 'finalize') return [];
  if (fn === 'refund') return [nativeToScVal(args[0], { type: 'address' })];
  return [nativeToScVal(args[0], { type: 'u32' })];
}

async function fetchCampaignDonors(campaignId, redis) {
  if (redis) {
    return await redis.smembers(`donors:${campaignId}`);
  }
  try {
    const res = await fetch(`${getBackendUrl()}/api/campaigns/${encodeURIComponent(campaignId)}/donors`);
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.donors) ? data.donors : [];
  } catch {
    return [];
  }
}

// "campaignId:donor" pairs already refunded. The contract has no is_refunded getter, so the keeper
// remembers successes and "Already refunded" failures instead of resubmitting them every tick.
// shortcut: in-memory, so a restart retries each done refund once (it fails cheaply in simulation).
const doneRefunds = new Set();

/**
 * Runs one keeper sweep across all factory-registered campaigns.
 */
export async function runKeeperTick(deps = {}) {
  const nowSec = deps.nowSec ?? Math.floor(Date.now() / 1000);
  const refunded = deps.refunded ?? doneRefunds;
  const listCampaigns = deps.listCampaigns ?? (() => listFactoryCampaigns());
  const readState = deps.getCampaignState ?? getCampaignState;
  const readMs = deps.getMilestone ?? getMilestone;
  const readSpec = deps.getMilestoneSpec ?? getMilestoneSpec;
  const getDonors = deps.getDonors ?? ((id) => fetchCampaignDonors(id, deps.redis));
  const execAction =
    deps.execAction ??
    (async (action) => {
      const kp = getKeeperKeypair();
      return await signAndSponsorTx(
        kp,
        action.campaignId,
        action.fn,
        buildKeeperScArgs(action.fn, action.args)
      );
    });

  const campaigns = await listCampaigns();
  const executed = [];

  for (const campaignId of campaigns) {
    try {
      const state = await readState(campaignId);
      const phase = Number(state.phase);
      const count = Number(state.milestone_count || 0);
      const milestones = [];
      if (phase === 1) {
        for (let i = 0; i < count; i++) {
          const [ms, spec] = await Promise.all([readMs(campaignId, i), readSpec(campaignId, i)]);
          milestones.push({ idx: i, ...ms, due: spec.due, amount_bps: spec.amount_bps });
        }
      }
      const donors =
        phase === 3 || phase === 4
          ? (await getDonors(campaignId)).filter((d) => !refunded.has(`${campaignId}:${d}`))
          : [];

      const actions = evaluateCampaignActions({
        campaignId,
        state,
        milestones,
        donors,
        nowSec,
      });

      for (const action of actions) {
        const refundKey = action.fn === 'refund' ? `${campaignId}:${action.args[0]}` : null;
        try {
          const res = await execAction(action);
          executed.push({ ...action, ok: true, res });
          if (refundKey) refunded.add(refundKey);
        } catch (err) {
          // Safe to retry: race-lost calls fail in simulation
          executed.push({ ...action, ok: false, error: err.message });
          if (refundKey && /Already refunded/i.test(err.message)) refunded.add(refundKey);
          // The sponsor allows few calls per wallet per minute; the rest wait for the next tick.
          if (/rate limit/i.test(err.message)) break;
        }
      }
    } catch (err) {
      console.warn(`[Keepers] Failed reading campaign ${campaignId}:`, err.message);
    }
  }

  return executed;
}

export function startKeepers(intervalMs = Number(process.env.KEEPER_INTERVAL_MS || 60_000)) {
  const redis = process.env.REDIS_URL
    ? new IORedis(process.env.REDIS_URL, { maxRetriesPerRequest: null })
    : null;

  const tick = async () => {
    try {
      const results = await runKeeperTick({ redis });
      if (results.length > 0) {
        console.log(`[Keepers] Tick actions:`, results);
      }
    } catch (err) {
      console.error('[Keepers] Tick error:', err.message);
    }
  };

  tick();
  const timer = setInterval(tick, intervalMs);
  console.log(`[Keepers] Running every ${intervalMs}ms`);
  return timer;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  startKeepers();
}
