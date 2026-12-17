// agent/mcp.js
// MCP server exposing read-only queries and unsigned XDR preparation tools (ARCHITECTURE §6).
// Never holds user private keys.
import 'dotenv/config';
import { pathToFileURL } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { fetchJsonFromIpfs } from './lib/ipfs.js';
import {
  buildUnsignedDonationXdr,
  buildUnsignedRefundXdr,
  buildUnsignedVetoXdr,
  getCampaignMetadata,
  getCampaignState,
  getMilestone,
  getMilestoneSpec,
  listFactoryCampaigns,
} from './lib/stellar.js';

export const MCP_TOOLS = [
  {
    name: 'list_campaigns',
    description: 'List campaigns registered in the factory with summaries and meta_cid',
    inputSchema: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: 'Optional substring filter on creator or meta_cid' },
      },
    },
  },
  {
    name: 'get_campaign',
    description: 'Get on-chain campaign state, milestones, and report CIDs',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'get_report',
    description: 'Fetch a verifier report JSON from IPFS by CID',
    inputSchema: {
      type: 'object',
      properties: { cid: { type: 'string' } },
      required: ['cid'],
    },
  },
  {
    name: 'prepare_donation',
    description: 'Build an unsigned Soroban transaction XDR for donate()',
    inputSchema: {
      type: 'object',
      properties: {
        campaign: { type: 'string' },
        donor: { type: 'string' },
        amount: { type: 'number', description: 'Amount in XLM' },
      },
      required: ['campaign', 'donor', 'amount'],
    },
  },
  {
    name: 'prepare_veto',
    description: 'Build an unsigned Soroban transaction XDR for veto()',
    inputSchema: {
      type: 'object',
      properties: {
        campaign: { type: 'string' },
        donor: { type: 'string' },
        idx: { type: 'number' },
      },
      required: ['campaign', 'donor', 'idx'],
    },
  },
  {
    name: 'prepare_refund',
    description: 'Build an unsigned Soroban transaction XDR for refund()',
    inputSchema: {
      type: 'object',
      properties: {
        campaign: { type: 'string' },
        donor: { type: 'string' },
      },
      required: ['campaign', 'donor'],
    },
  },
];

export async function executeMcpTool(name, args = {}, deps = {}) {
  const listFn = deps.listFactoryCampaigns ?? listFactoryCampaigns;
  const metaFn = deps.getCampaignMetadata ?? getCampaignMetadata;
  const stateFn = deps.getCampaignState ?? getCampaignState;
  const msFn = deps.getMilestone ?? getMilestone;
  const specFn = deps.getMilestoneSpec ?? getMilestoneSpec;
  const reportFn = deps.fetchJsonFromIpfs ?? fetchJsonFromIpfs;
  const prepDonate = deps.buildUnsignedDonationXdr ?? buildUnsignedDonationXdr;
  const prepVeto = deps.buildUnsignedVetoXdr ?? buildUnsignedVetoXdr;
  const prepRefund = deps.buildUnsignedRefundXdr ?? buildUnsignedRefundXdr;

  switch (name) {
    case 'list_campaigns': {
      const addresses = await listFn();
      const filter = args.filter ? String(args.filter).toLowerCase() : '';
      const summaries = [];
      for (const id of addresses) {
        const meta = await metaFn(id);
        const item = {
          id,
          creator: meta.creator,
          meta_cid: meta.meta_cid,
          milestone_count: Number(meta.milestone_count),
          created_at: Number(meta.created_at),
        };
        if (
          !filter ||
          id.toLowerCase().includes(filter) ||
          String(item.creator).toLowerCase().includes(filter) ||
          String(item.meta_cid).toLowerCase().includes(filter)
        ) {
          summaries.push(item);
        }
      }
      return summaries;
    }

    case 'get_campaign': {
      const id = String(args.id);
      const state = await stateFn(id);
      const count = Number(state.milestone_count || 0);
      const milestones = [];
      for (let i = 0; i < count; i++) {
        const [ms, spec] = await Promise.all([msFn(id, i), specFn(id, i)]);
        milestones.push({ idx: i, ...spec, ...ms });
      }
      return { id, state, milestones };
    }

    case 'get_report': {
      return await reportFn(String(args.cid));
    }

    case 'prepare_donation': {
      const amountStroops = BigInt(Math.round(Number(args.amount) * 10_000_000));
      const xdrStr = await prepDonate(String(args.campaign), String(args.donor), amountStroops);
      return { unsignedXdr: xdrStr };
    }

    case 'prepare_veto': {
      const xdrStr = await prepVeto(String(args.campaign), String(args.donor), Number(args.idx));
      return { unsignedXdr: xdrStr };
    }

    case 'prepare_refund': {
      const xdrStr = await prepRefund(String(args.campaign), String(args.donor));
      return { unsignedXdr: xdrStr };
    }

    default:
      throw new Error(`Unknown MCP tool: ${name}`);
  }
}

export function createMcpServer(deps = {}) {
  const server = new Server(
    { name: 'pledgeproof-mcp', version: '1.0.0' },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: MCP_TOOLS,
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const result = await executeMcpTool(
      request.params.name,
      request.params.arguments || {},
      deps
    );
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(result, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2),
        },
      ],
    };
  });

  return server;
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
