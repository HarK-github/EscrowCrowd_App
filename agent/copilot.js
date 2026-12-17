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
      'Respond ONLY with JSON: {"reply":"one or two friendly sentences explaining the plan","title":"...","description":"...","goalXlm":100,"milestones":[{"title":"...","amount_bps":5000,"due_offset_hours":72,"checklist":["invoice","photo_proof"]}]}',
    prompt: `Draft milestones, checklists, and a realistic XLM goal for this project:\n${description}`,
  });

  const cleaned = text.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  return JSON.parse(cleaned);
}

// Chat limits: the endpoint is public, so keep prompts small.
export const COPILOT_MAX_MESSAGES = 12;
export const COPILOT_MAX_CHARS = 2000;
const badInput = (msg) => Object.assign(new Error(msg), { code: 'BAD_INPUT' });

/**
 * Chat turn for the in-app copilot: turns the conversation so far into a campaign plan
 * shaped for the frontend's launch form (percent shares, per-step due offsets in minutes).
 * The creator reviews and signs it there; nothing is pinned or built here.
 */
export async function chatDraft(messages, deps = {}) {
  const callLlm = deps.callLlm ?? callCopilotLlm;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > COPILOT_MAX_MESSAGES) {
    throw badInput(`Send between 1 and ${COPILOT_MAX_MESSAGES} messages.`);
  }
  const turns = messages.map((m) => {
    const role = m?.role === 'assistant' ? 'Copilot' : 'Creator';
    const content = typeof m?.content === 'string' ? m.content.trim() : '';
    if (!content || content.length > COPILOT_MAX_CHARS) {
      throw badInput(`Each message must be 1-${COPILOT_MAX_CHARS} characters.`);
    }
    return `${role}: ${content}`;
  });

  const proposal = await callLlm(
    `Conversation so far (apply the creator's latest requests to the plan):\n${turns.join('\n')}`
  );
  const plan = normalizeMilestonePlan(proposal?.milestones, 0);
  let prevDue = 0;
  const milestones = plan.map((m) => {
    const stepMinutes = Math.round((m.due - prevDue) / 60);
    prevDue = m.due;
    return { title: m.title.slice(0, 120), percent: m.amount_bps / 100, dueOffsetMinutes: stepMinutes, checklist: m.checklist };
  });

  return {
    reply: String(proposal?.reply || 'Here is a plan you can review and launch.').slice(0, 600),
    draft: {
      title: String(proposal?.title || 'Untitled Campaign').slice(0, 200),
      description: String(proposal?.description || '').slice(0, 5000),
      goalXlm: Math.max(1, Number(proposal?.goalXlm) || 100),
      milestones,
    },
  };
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
