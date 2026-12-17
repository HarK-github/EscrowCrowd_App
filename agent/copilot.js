// agent/copilot.js
// Creator copilot (ARCHITECTURE §5.3):
// Drafts milestones, checklists, and a realistic goal, pins metadata JSON to IPFS,
// and returns an unsigned factory.create_campaign XDR.
import 'dotenv/config';
import { generateText } from 'ai';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { addJsonToIpfs } from './lib/ipfs.js';
import { buildUnsignedCreateCampaignXdr, TESTNET_NATIVE_SAC } from './lib/stellar.js';

export function normalizeMilestonePlan(rawMilestones, deadlineSec) {
  const list = Array.isArray(rawMilestones) && rawMilestones.length > 0
    ? rawMilestones
    : [
        { title: 'Initial Milestone', amount_bps: 4000, due_offset_hours: 48, checklist: ['invoice'] },
        { title: 'Final Delivery', amount_bps: 6000, due_offset_hours: 96, checklist: ['delivery_receipt'] },
      ];

  const totalRaw = list.reduce((s, m) => s + Math.max(1, Number(m.amount_bps || 0)), 0);
  let assigned = 0;
  let prevDue = deadlineSec;

  return list.map((m, idx) => {
    let bps;
    if (idx === list.length - 1) {
      bps = 10_000 - assigned;
    } else {
      bps = Math.max(1, Math.round((Math.max(1, Number(m.amount_bps || 0)) / totalRaw) * 10_000));
      assigned += bps;
    }

    const offsetSecs = Math.max(3600, Math.round(Number(m.due_offset_hours || 48) * 3600));
    prevDue += offsetSecs;

    const checklist =
      Array.isArray(m.checklist) && m.checklist.length > 0
        ? m.checklist.map((c) => String(c).trim()).filter(Boolean)
        : ['evidence'];

    return {
      title: String(m.title || `Milestone ${idx + 1}`),
      amount_bps: bps,
      due: prevDue,
      checklist,
    };
  });
}

async function callCopilotLlm(description) {
  const apiKey = process.env.LLM_API_KEY;
  if (!apiKey) {
    throw new Error('LLM_API_KEY is not configured');
  }
  const modelName = process.env.LLM_MODEL || 'gemini-2.5-flash';
  const google = createGoogleGenerativeAI({ apiKey });

  const { text } = await generateText({
    model: google(modelName),
    system:
      'You help crowdfunding creators structure milestone-based escrow campaigns. ' +
      'Respond ONLY with JSON: {"title":"...","description":"...","goalXlm":100,"milestones":[{"title":"...","amount_bps":5000,"due_offset_hours":72,"checklist":["invoice","photo_proof"]}]}',
    prompt: `Draft milestones, checklists, and a realistic XLM goal for this project:\n${description}`,
  });

  const cleaned = text.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  return JSON.parse(cleaned);
}

/**
 * Generates a campaign proposal, pins metadata JSON to IPFS, and returns an unsigned XDR.
 */
export async function draftCampaign(
  {
    description,
    creator,
    verifier,
    token = TESTNET_NATIVE_SAC,
    fundingHours = 24,
    vetoWindowSecs = 48 * 3600,
    nowSec = Math.floor(Date.now() / 1000),
  },
  deps = {}
) {
  const callLlm = deps.callLlm ?? callCopilotLlm;
  const pinJson = deps.addJsonToIpfs ?? addJsonToIpfs;
  const buildXdr = deps.buildUnsignedCreateCampaignXdr ?? buildUnsignedCreateCampaignXdr;

  const proposal = await callLlm(description);
  const deadline = nowSec + Math.max(60, Math.round(fundingHours * 3600));
  const milestones = normalizeMilestonePlan(proposal.milestones, deadline);

  const metadata = {
    title: String(proposal.title || 'Untitled Campaign').slice(0, 200),
    description: String(proposal.description || description).slice(0, 5000),
    milestones,
  };

  const metaCid = await pinJson(metadata, 'metadata.json');
  const goalXlm = Math.max(1, Number(proposal.goalXlm || 100));
  const goalStroops = BigInt(Math.round(goalXlm * 10_000_000));

  const unsignedXdr = await buildXdr({
    creator,
    token,
    goalStroops,
    deadline,
    milestones: milestones.map(({ amount_bps, due }) => ({ amount_bps, due })),
    verifiers: [verifier],
    vetoWindowSecs,
    metaCid,
  });

  return { metaCid, metadata, goalXlm, deadline, unsignedXdr };
}
