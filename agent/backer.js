// agent/backer.js
// Backer agent (ARCHITECTURE §5.4). The backer sets preferences and a budget once; this agent
// reads factory campaigns and verifier reports, donates to matching campaigns, and vetoes an
// approved milestone when the verifier's own report carries red flags.
// It signs only with an agent session key registered in the backer's policy_account, so the
// contract enforces the per-transaction and per-period caps even if this process misbehaves.
import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { Keypair, nativeToScVal } from '@stellar/stellar-sdk';
import {
  TESTNET_NATIVE_SAC,
  getCampaignState,
  getMilestone,
  listFactoryCampaigns,
  signAndSponsorAsPolicyAccount,
  simulateRead,
} from './lib/stellar.js';
import { fetchJsonFromIpfs } from './lib/ipfs.js';

const STROOPS_PER_XLM = 10_000_000;

export function loadBackerPrefs(env = process.env) {
  const xlm = (v, d) => Math.round(Number(v ?? d) * STROOPS_PER_XLM);
  return {
    keywords: (env.BACKER_KEYWORDS || '')
      .split(',')
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean),
    perCampaign: xlm(env.BACKER_PER_CAMPAIGN_XLM, 40),
    budget: xlm(env.BACKER_BUDGET_XLM, 100),
    minConfidence: Number(env.BACKER_MIN_CONFIDENCE ?? 0.8),
    autoVeto: env.BACKER_AUTO_VETO !== 'false',
  };
}

function matches(meta, keywords) {
  if (keywords.length === 0) return true;
  const text = `${meta?.title ?? ''} ${meta?.description ?? ''} ${meta?.category ?? ''}`.toLowerCase();
  return keywords.some((k) => text.includes(k));
}

/** Red flags in a verifier report that justify a veto. A missing report is itself a red flag. */
export function reportRedFlags(report, minConfidence) {
  if (!report) return ['verifier report unavailable'];
  const flags = Array.isArray(report.fraud_signals) ? [...report.fraud_signals] : [];
  if (Number(report.confidence ?? 0) < minConfidence) flags.push(`low verifier confidence (${report.confidence})`);
  return flags;
}

/**
 * Pure decision step. `campaigns`: [{ id, state, meta, milestones: [{ idx, status, window_end, report }], myDonation }].
 * `spent`: what this agent already donated (stroops). Returns donate and veto actions, budget-limited.
 */
export function decideBackerActions({ campaigns, prefs, spent = 0, nowSec, allowedToken = TESTNET_NATIVE_SAC }) {
  const actions = [];
  let remaining = prefs.budget - spent;

  for (const c of campaigns) {
    const phase = Number(c.state.phase);
    const mine = BigInt(c.myDonation ?? 0);

    // Never donate real XLM into a campaign configured with a foreign/fake token contract.
    if (
      phase === 0 &&
      c.state.token === allowedToken &&
      mine === 0n &&
      nowSec < Number(c.state.deadline) &&
      matches(c.meta, prefs.keywords)
    ) {
      const stillNeeded = Number(BigInt(c.state.goal) - BigInt(c.state.total_raised));
      const amount = Math.min(prefs.perCampaign, remaining, stillNeeded);
      if (amount > 0) {
        actions.push({ campaignId: c.id, fn: 'donate', amount, reason: `matches ${prefs.keywords.join(', ') || 'any'}` });
        remaining -= amount;
      }
    }

    // Only a donor can veto, and only an approved milestone inside its veto window.
    if (phase === 1 && mine > 0n && prefs.autoVeto) {
      for (const ms of c.milestones ?? []) {
        if (Number(ms.status) !== 3 || nowSec >= Number(ms.window_end)) continue;
        const flags = reportRedFlags(ms.report, prefs.minConfidence);
        if (flags.length > 0) actions.push({ campaignId: c.id, fn: 'veto', idx: ms.idx, reason: flags.join('; ') });
      }
    }
  }
  return actions;
}

async function loadCampaign(id, account, deps) {
  const state = await deps.getCampaignState(id);
  let meta = null;
  try {
    meta = await deps.fetchJson(state.meta_cid, { timeoutMs: 30_000 });
  } catch {
    meta = null; // unknown metadata only means no keyword match
  }
  const milestones = [];
  if (Number(state.phase) === 1) {
    for (let idx = 0; idx < Number(state.milestone_count); idx++) {
      const ms = await deps.getMilestone(id, idx);
      let report = null;
      if (Number(ms.status) === 3 && ms.report_cid) {
        try {
          report = await deps.fetchJson(ms.report_cid, { timeoutMs: 30_000 });
        } catch {
          report = null;
        }
      }
      milestones.push({ idx, status: ms.status, window_end: ms.window_end, report });
    }
  }
  return { id, state, meta, milestones, myDonation: await deps.getDonation(id, account) };
}

/**
 * One pass: read campaigns, decide, act. Failures of one action (e.g. the policy refusing an
 * over-cap donation on-chain) are reported and do not stop the others.
 */
export async function runBackerTick(deps) {
  const prefs = deps.prefs;
  const ids = await deps.listCampaigns();
  const campaigns = [];
  for (const id of ids) {
    try {
      campaigns.push(await loadCampaign(id, deps.account, deps));
    } catch (err) {
      deps.log?.(`[Backer] skip ${id}: ${err.message}`);
    }
  }
  const spent = campaigns.reduce((sum, c) => sum + Number(c.myDonation ?? 0), 0);
  const actions = decideBackerActions({ campaigns, prefs, spent, nowSec: deps.nowSec ?? Math.floor(Date.now() / 1000) });

  const results = [];
  for (const a of actions) {
    try {
      const res = await deps.send(a);
      results.push({ ...a, ok: true, txHash: res?.txHash ?? res?.hash });
    } catch (err) {
      results.push({ ...a, ok: false, error: err.message });
    }
    deps.log?.(`[Backer] ${a.fn} ${a.campaignId} ${a.amount ?? a.idx}: ${results.at(-1).ok ? 'ok' : results.at(-1).error}`);
  }
  return results;
}

function liveDeps() {
  const secret = process.env.BACKER_SESSION_SECRET;
  const account = process.env.BACKER_POLICY_ACCOUNT;
  if (!secret || !account) {
    throw new Error('BACKER_SESSION_SECRET and BACKER_POLICY_ACCOUNT are required for the backer agent.');
  }
  const sessionKp = Keypair.fromSecret(secret);
  const me = nativeToScVal(account, { type: 'address' });
  return {
    account,
    prefs: loadBackerPrefs(),
    log: console.log,
    listCampaigns: async () => (await listFactoryCampaigns()).map(String),
    getCampaignState,
    getMilestone,
    fetchJson: fetchJsonFromIpfs,
    getDonation: async (id) => (await simulateRead(id, 'get_donation', [me])) ?? 0,
    send: (a) =>
      signAndSponsorAsPolicyAccount(
        sessionKp,
        account,
        a.campaignId,
        a.fn,
        a.fn === 'donate'
          ? [me, nativeToScVal(BigInt(a.amount), { type: 'i128' })]
          : [me, nativeToScVal(a.idx, { type: 'u32' })]
      ),
  };
}

export function startBacker(intervalMs = Number(process.env.BACKER_INTERVAL_MS || 60_000)) {
  const deps = liveDeps();
  const tick = () => runBackerTick(deps).catch((err) => console.error('[Backer] tick failed:', err.message));
  tick();
  return setInterval(tick, intervalMs);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startBacker();
}
