import express from 'express';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { Server } from 'socket.io';
import cors from 'cors';
import {
  rpc,
  Horizon,
  Contract,
  Account,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  scValToNative,
} from '@stellar/stellar-sdk';
import 'dotenv/config';
import { enqueueSponsorTx, enqueueVerifyJob } from './queue.js';
import { startWorker } from './worker.js';
import {
  getSponsorKeypair,
  sponsorAvailable,
  setSponsorAvailable,
  checkRateLimit,
} from './sponsor.js';
import {
  incrWithExpiry,
  getCursor,
  setCursor,
  addDonor,
  getDonors,
  getFileHashCampaign,
  markFileHash,
  addKnownContract,
  replaceKnownContracts,
  getKnownContracts,
  getPendingVerifyJobs,
  ackPendingVerifyJob,
} from './store.js';
import {
  detectMimeFromBytes,
  sha256Hex,
  validateManifestBody,
  addBufferToIpfs,
  fetchBufferFromIpfs,
  MAX_UPLOAD_BYTES,
  MAX_MANIFEST_BYTES,
} from './ipfs.js';

const RPC_URL = process.env.RPC_URL || 'https://soroban-testnet.stellar.org';
const HORIZON_URL = process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org';
const NETWORK_PASSPHRASE = process.env.STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
const FACTORY_CONTRACT_ID = process.env.FACTORY_CONTRACT_ID || '';

const rpcServer = new rpc.Server(RPC_URL);
const horizonServer = new Horizon.Server(HORIZON_URL);

function extractContractIdString(rawId) {
  if (typeof rawId === 'string') return rawId;
  if (rawId && typeof rawId.contractId === 'function') return rawId.contractId();
  if (rawId && typeof rawId.address === 'function') return rawId.address().toString();
  return String(rawId);
}

let agentStarted = false;

// Optional comma-separated allowlist for browser origins; unset keeps the open local-dev behaviour.
const CORS_ORIGINS = (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
const corsOrigin = CORS_ORIGINS.length ? CORS_ORIGINS : '*';

/**
 * Creates the Express app (parameterizable dependencies for unit testing).
 */
export function createApp(deps = {}) {
  const app = express();
  app.set('trust proxy', 1);
  app.use(cors({ origin: corsOrigin }));

  const ipfsAdd = deps.addBufferToIpfs ?? addBufferToIpfs;
  const ipfsFetch = deps.fetchBufferFromIpfs ?? fetchBufferFromIpfs;
  const rateIncr = deps.incrWithExpiry ?? incrWithExpiry;
  const uploadLimitPerMin = deps.uploadLimitPerMin ?? Number(process.env.UPLOAD_MAX_PER_MIN || 30);

  // ─── IPFS Upload Endpoints (ARCHITECTURE §4 & §7) ─────────────────────────
  app.post(
    '/api/upload',
    // Rate-limit before express.raw buffers up to MAX_UPLOAD_BYTES of body.
    async (req, res, next) => {
      try {
        const ip = req.ip || req.socket?.remoteAddress || 'unknown';
        const count = await rateIncr(`upload:${ip}`, 60);
        if (count > uploadLimitPerMin) {
          return res.status(429).json({ error: 'Upload rate limit exceeded. Try again shortly.' });
        }
      } catch (err) {
        return res.status(500).json({ error: err.message });
      }
      if (!req.headers['content-type']) {
        req.headers['content-type'] = 'application/octet-stream';
      }
      next();
    },
    express.raw({ limit: MAX_UPLOAD_BYTES, type: '*/*' }),
    async (req, res) => {
      try {
        const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (buf.length === 0) {
          return res.status(400).json({ error: 'Empty upload body.' });
        }

        const mime = detectMimeFromBytes(buf);
        if (!mime) {
          return res.status(400).json({
            error: 'Unsupported file type. Only PDF, PNG, and JPEG files are allowed.',
          });
        }

        const sha256 = sha256Hex(buf);
        const filename = String(req.header('x-filename') || 'evidence').slice(0, 128);
        const { cid } = await ipfsAdd(buf, filename);

        return res.json({ cid, sha256, mime });
      } catch (err) {
        console.error('[IPFS] Upload error:', err?.cause || err.message);
        return res.status(502).json({ error: err.message || 'IPFS upload failed' });
      }
    }
  );

  app.post(
    '/api/upload/manifest',
    express.json({ limit: MAX_MANIFEST_BYTES }),
    async (req, res) => {
      try {
        const check = validateManifestBody(req.body);
        if (!check.valid) {
          return res.status(400).json({ error: check.error });
        }

        const payload = Buffer.from(JSON.stringify(req.body), 'utf8');
        const filename = check.kind === 'metadata' ? 'metadata.json' : 'manifest.json';
        const { cid } = await ipfsAdd(payload, filename);
        return res.json({ cid });
      } catch (err) {
        console.error('[IPFS] Manifest upload error:', err?.cause || err.message);
        return res.status(502).json({ error: err.message || 'IPFS manifest upload failed' });
      }
    }
  );

  // Proxy IPFS reads so browser requests never hit Kubo's 403 / CORS restriction
  app.get('/api/ipfs/:cid', async (req, res) => {
    const cid = String(req.params.cid || '');
    if (!/^[a-zA-Z0-9_-]{4,100}$/.test(cid)) {
      return res.status(400).json({ error: 'Invalid CID format.' });
    }
    try {
      const { buffer, contentType } = await ipfsFetch(cid);
      // Never echo the gateway's type (it could say text/html): only sniffed media or JSON pass.
      const sniffed = detectMimeFromBytes(buffer);
      const isJson = /^application\/json\b/i.test(contentType || '');
      res.setHeader('Content-Type', sniffed || (isJson ? 'application/json' : 'application/octet-stream'));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (!sniffed) res.setHeader('Content-Security-Policy', 'sandbox'); // not on PDFs: breaks Chrome's viewer
      return res.send(buffer);
    } catch (err) {
      if (err?.code === 'IPFS_TOO_LARGE') {
        return res.status(413).json({ error: err.message });
      }
      return res.status(404).json({ error: err.message || 'CID not found on IPFS' });
    }
  });

  // JSON parser for remaining API routes
  app.use(express.json());

  // Payload-too-large error handler (e.g. > 10 MB upload or > 50 KB manifest)
  app.use((err, _req, res, next) => {
    if (err?.type === 'entity.too.large' || err?.status === 413) {
      return res.status(413).json({ error: 'Payload exceeds allowed size limit.' });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON body.' });
    }
    return next(err);
  });

  // ─── Health & Discovery ───────────────────────────────────────────────────
  app.get('/health', (_req, res) => {
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      sponsorAvailable,
      agentEnabled: agentStarted,
    });
  });

  app.get('/api/campaigns', async (_req, res) => {
    const known = await getKnownContracts();
    res.json({ factoryId: process.env.FACTORY_CONTRACT_ID || FACTORY_CONTRACT_ID, campaigns: known });
  });

  app.get('/api/campaigns/:id/donors', async (req, res) => {
    const donors = await getDonors(req.params.id);
    res.json({ campaignId: req.params.id, donors });
  });

  // Internal bridge for agent/verifier & file-hash duplicate checks when Redis is unset.
  // With INTERNAL_API_SECRET set, callers must send it as X-Internal-Secret; without it, only
  // loopback callers are allowed (socket address, not req.ip, which X-Forwarded-For can fake).
  const internalSecret = deps.internalSecret ?? process.env.INTERNAL_API_SECRET;
  const internalOnly = (req, res, next) => {
    const ok = internalSecret
      ? req.get('x-internal-secret') === internalSecret
      : ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
    if (!ok) return res.status(401).json({ error: 'Internal endpoint.' });
    next();
  };
  app.use(['/api/verify-jobs', '/api/file-hashes'], internalOnly);

  app.get('/api/verify-jobs', (_req, res) => {
    res.json({ jobs: getPendingVerifyJobs() });
  });

  app.post('/api/verify-jobs/:id/ack', (req, res) => {
    const ok = ackPendingVerifyJob(req.params.id);
    res.json({ acknowledged: ok });
  });

  app.get('/api/file-hashes/:sha256', async (req, res) => {
    const campaignId = await getFileHashCampaign(req.params.sha256);
    res.json({ exists: Boolean(campaignId), campaignId: campaignId || null });
  });

  app.post('/api/file-hashes', async (req, res) => {
    const { sha256, campaignId } = req.body ?? {};
    if (!sha256 || !campaignId) {
      return res.status(400).json({ error: 'Missing sha256 or campaignId' });
    }
    await markFileHash(sha256, campaignId);
    return res.json({ ok: true });
  });

  // ─── Creator Copilot chat (agent/copilot.js) ──────────────────────────────
  // Returns a draft plan only; the creator reviews it and signs the launch in their wallet.
  const copilotLimitPerMin = deps.copilotLimitPerMin ?? Number(process.env.COPILOT_MAX_PER_MIN || 10);
  app.post('/api/copilot/chat', async (req, res) => {
    try {
      const ip = req.ip || req.socket?.remoteAddress || 'unknown';
      if ((await rateIncr(`copilot:${ip}`, 60)) > copilotLimitPerMin) {
        return res.status(429).json({ error: 'Too many copilot requests. Try again in a minute.' });
      }
      // UX gate only: a bare address proves no key ownership, so the per-IP limit above stays the real cap.
      const wallet = req.body?.walletAddress;
      if (typeof wallet !== 'string' || !StrKey.isValidEd25519PublicKey(wallet)) {
        return res.status(401).json({ error: 'Connect a Stellar wallet to use Accord Copilot.' });
      }
      const chatDraft = deps.chatDraft ?? (await import('../agent/copilot.js')).chatDraft;
      const { messages, documents, campaignContext, currentDraft } = req.body;
      return res.json(await chatDraft(messages, { documents, campaignContext, currentDraft }));
    } catch (err) {
      if (err.code === 'BAD_INPUT') return res.status(400).json({ error: err.message });
      console.error('[Copilot]', err.message);
      return res.status(502).json({ error: 'The copilot could not answer right now.' });
    }
  });

  // ─── Gasless Sponsorship Endpoints ────────────────────────────────────────
  app.get('/api/sponsor-status', async (_req, res) => {
    try {
      const sponsorKp = getSponsorKeypair();
      const acct = await horizonServer.loadAccount(sponsorKp.publicKey());
      const xlm = parseFloat(
        acct.balances.find((b) => b.asset_type === 'native')?.balance ?? '0'
      );
      setSponsorAvailable(xlm >= 5);
      return res.json({ available: xlm >= 5, balance: xlm });
    } catch {
      setSponsorAvailable(false);
      return res.json({ available: false, balance: 0 });
    }
  });

  app.post('/api/sponsor-tx', async (req, res) => {
    if (!sponsorAvailable) {
      return res.status(503).json({
        error: 'Gas sponsorship is temporarily unavailable. Please submit normally.',
        fallback: true,
      });
    }

    const { innerTxXdr, userAddress } = req.body ?? {};
    if (!innerTxXdr || !userAddress) {
      return res.status(400).json({ error: 'Missing required fields: innerTxXdr, userAddress' });
    }

    try {
      checkRateLimit(req, userAddress);
      const result = await enqueueSponsorTx({ innerTxXdr, userAddress });
      return res.json(result);
    } catch (err) {
      const status = err.status === 429 ? 429 : 400;
      console.warn(`[Sponsor] Request rejected or failed: ${err.message}`);
      return res.status(status).json({
        error: err.message,
        fallback: status === 429,
      });
    }
  });

  return app;
}

const app = createApp();
const server = createServer(app);
const io = new Server(server, {
  cors: {
    origin: corsOrigin,
    methods: ['GET', 'POST'],
  },
});

const activeCampaigns = new Set();

async function syncFactoryCampaigns() {
  const factoryId = process.env.FACTORY_CONTRACT_ID || FACTORY_CONTRACT_ID;
  if (!factoryId) return;
  const PAGE = 100;
  const synced = [];
  let loadedAnyPage = false;
  try {
    const contract = new Contract(factoryId);
    for (let offset = 0; ; offset += PAGE) {
      const dummy = new Account(Keypair.random().publicKey(), '0');
      const tx = new TransactionBuilder(dummy, {
        fee: '100',
        networkPassphrase: NETWORK_PASSPHRASE,
      })
        .addOperation(
          contract.call(
            'get_all_campaigns',
            nativeToScVal(offset, { type: 'u32' }),
            nativeToScVal(PAGE, { type: 'u32' })
          )
        )
        .setTimeout(30)
        .build();

      const sim = await rpcServer.simulateTransaction(tx);
      if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) break;
      const addresses = scValToNative(sim.result.retval);
      if (!Array.isArray(addresses)) break;
      loadedAnyPage = true;
      for (const addr of addresses) {
        if (typeof addr === 'string' && StrKey.isValidContract(addr)) {
          synced.push(addr);
        }
      }
      if (addresses.length < PAGE) break;
    }

    if (!loadedAnyPage) return;

    const officialId = process.env.CROWDFUND_CONTRACT_ID;
    if (officialId && StrKey.isValidContract(officialId) && !synced.includes(officialId)) {
      synced.push(officialId);
    }

    activeCampaigns.clear();
    for (const addr of synced) {
      activeCampaigns.add(addr);
    }
    await replaceKnownContracts(synced);
  } catch (err) {
    console.warn('[Indexer] Failed to sync factory campaigns:', err.message);
  }
}

async function checkSponsorBalance() {
  try {
    const sponsorKp = getSponsorKeypair();
    const acct = await horizonServer.loadAccount(sponsorKp.publicKey());
    const xlm = parseFloat(
      acct.balances.find((b) => b.asset_type === 'native')?.balance ?? '0'
    );
    if (xlm < 5) {
      setSponsorAvailable(false);
      console.warn(`[Sponsor] LOW BALANCE: ${xlm} XLM — sponsorship suspended until recharged.`);
    } else {
      setSponsorAvailable(true);
      console.log(`[Sponsor] Balance OK: ${xlm} XLM — sponsorship active.`);
    }
  } catch {
    setSponsorAvailable(false);
  }
}

io.on('connection', (socket) => {
  console.log(`Client connected: ${socket.id}`);

  socket.on('subscribe_campaign', (contractId) => {
    if (typeof contractId !== 'string' || !StrKey.isValidContract(contractId)) {
      return;
    }
    // Join the Socket.IO room only; never trust client input for indexing or fee sponsorship.
    socket.join(contractId);
    console.log(`Socket ${socket.id} subscribed to ${contractId}`);
  });

  socket.on('disconnect', () => {
    console.log(`Client disconnected: ${socket.id}`);
  });
});

async function handleContractEvent(e) {
  const topic0 = scValToNative(e.topic[0]);
  const contractId = extractContractIdString(e.contractId);
  const factoryId = process.env.FACTORY_CONTRACT_ID || FACTORY_CONTRACT_ID;

  // Factory registration event
  if (factoryId && contractId === factoryId && topic0 === 'reg') {
    const deployedId = scValToNative(e.topic[1]).toString();
    activeCampaigns.add(deployedId);
    await addKnownContract(deployedId);
    console.log(`[Indexer] Registered new factory campaign: ${deployedId}`);
    return;
  }

  const base = {
    campaignId: contractId,
    ledger: e.ledger,
    txHash: e.txHash,
    timestamp: e.ledgerClosedAt,
  };

  if (topic0 === 'donate') {
    const donor = scValToNative(e.topic[1]).toString();
    const amountStroops = scValToNative(e.value);
    const amount = (Number(amountStroops) / 10_000_000).toString();
    await addDonor(contractId, donor);
    const evt = { ...base, donor, amount };
    io.to(contractId).emit('new_donation', evt);
    io.emit('new_donation', evt);
    return;
  }

  if (topic0 === 'final') {
    const phase = Number(scValToNative(e.value));
    const evt = { ...base, phase };
    io.to(contractId).emit('campaign_finalized', evt);
    io.emit('campaign_finalized', evt);
    return;
  }

  if (topic0 === 'ms_sub') {
    const idx = Number(scValToNative(e.topic[1]));
    const round = Number(scValToNative(e.topic[2]));
    const evidenceCid = String(scValToNative(e.value));
    const evt = { ...base, idx, round, evidenceCid };
    io.to(contractId).emit('milestone_submitted', evt);
    io.emit('milestone_submitted', evt);
    await enqueueVerifyJob({ campaignId: contractId, idx, round, evidenceCid });
    return;
  }

  if (topic0 === 'ms_att') {
    const idx = Number(scValToNative(e.topic[1]));
    const round = Number(scValToNative(e.topic[2]));
    const [approve, reportCid] = scValToNative(e.value);
    const evt = { ...base, idx, round, approve: Boolean(approve), reportCid: String(reportCid) };
    io.to(contractId).emit('verdict_posted', evt);
    io.emit('verdict_posted', evt);
    return;
  }

  if (topic0 === 'ms_exp') {
    const idx = Number(scValToNative(e.topic[1]));
    const round = Number(scValToNative(e.topic[2]));
    const evt = { ...base, idx, round };
    io.to(contractId).emit('review_expired', evt);
    io.emit('review_expired', evt);
    return;
  }

  if (topic0 === 'ms_veto') {
    const idx = Number(scValToNative(e.topic[1]));
    const round = Number(scValToNative(e.topic[2]));
    const [donor, vetoWeight] = scValToNative(e.value);
    const evt = { ...base, idx, round, donor: donor.toString(), vetoWeight: String(vetoWeight) };
    io.to(contractId).emit('vetoed', evt);
    io.emit('vetoed', evt);
    return;
  }

  if (topic0 === 'ms_rel') {
    const idx = Number(scValToNative(e.topic[1]));
    const payout = String(scValToNative(e.value));
    const evt = { ...base, idx, payout };
    io.to(contractId).emit('released', evt);
    io.emit('released', evt);
    return;
  }

  if (topic0 === 'cancel') {
    const idx = Number(scValToNative(e.topic[1]));
    const evt = { ...base, idx };
    io.to(contractId).emit('cancelled', evt);
    io.emit('cancelled', evt);
    return;
  }

  if (topic0 === 'refund') {
    const donor = scValToNative(e.topic[1]).toString();
    const amount = String(scValToNative(e.value));
    const evt = { ...base, donor, amount };
    io.to(contractId).emit('refunded', evt);
    io.emit('refunded', evt);
  }
}

async function fetchLatestLedgerSeq() {
  const res = await fetch(RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getLatestLedger' }),
  });
  if (!res.ok) throw new Error(`RPC getLatestLedger HTTP ${res.status}`);
  const data = await res.json();
  return data?.result?.sequence ? Number(data.result.sequence) : null;
}

// deps lets tests stub the RPC; production calls it with none.
async function pollEventsOnce(deps = {}) {
  const latestLedger = deps.fetchLatestLedgerSeq ?? fetchLatestLedgerSeq;
  const getHealth = deps.getHealth ?? (() => rpcServer.getHealth());
  const getEvents = deps.getEvents ?? ((req) => rpcServer.getEvents(req));
  const onEvent = deps.handleContractEvent ?? handleContractEvent;
  const factoryId = 'factoryId' in deps ? deps.factoryId : process.env.FACTORY_CONTRACT_ID || FACTORY_CONTRACT_ID;
  const targets = deps.targets ?? activeCampaigns;
  if (targets.size === 0 && !factoryId) return;
  const LIMIT = 100;

  try {
    const currentSeq = await latestLedger();
    if (!currentSeq) return;

    let oldestLedger = 0;
    try {
      const health = await getHealth();
      if (health?.oldestLedger) oldestLedger = Number(health.oldestLedger);
    } catch (err) {
      console.warn('[Indexer] Could not fetch RPC oldestLedger:', err.message);
    }

    let lastCheckedLedger = await getCursor();
    if (lastCheckedLedger === 0) {
      lastCheckedLedger = Math.max(1, currentSeq - 10);
    }
    let startLedger = lastCheckedLedger + 1;
    if (oldestLedger > 0 && startLedger < oldestLedger) {
      console.warn(`[Indexer] Cursor ${lastCheckedLedger} fell behind RPC oldestLedger ${oldestLedger}; skipping ahead.`);
      startLedger = oldestLedger;
    }

    if (currentSeq >= startLedger) {
      // Campaigns registered (factory "reg") during this pass are picked up in the same pass,
      // from the same start ledger, so their first donations aren't skipped by the cursor.
      const polled = new Set();
      const pending = () =>
        [...(factoryId ? [factoryId] : []), ...targets].filter((id) => !polled.has(id));
      for (let ids = pending(); ids.length > 0; ids = pending()) {
        const chunk = ids.slice(0, 5);
        chunk.forEach((id) => polled.add(id));
        const filters = [{ type: 'contract', contractIds: chunk }];
        // endLedger is exclusive: stop at currentSeq so the next pass starts exactly after it.
        let req = { startLedger, endLedger: currentSeq + 1, filters, limit: LIMIT };
        for (;;) {
          const eventsRes = await getEvents(req);
          const events = eventsRes?.events ?? [];
          for (const e of events) {
            if (e.type === 'contract' && e.inSuccessfulContractCall !== false) {
              try {
                await onEvent(e);
              } catch (err) {
                console.error('[Indexer] Error parsing event:', err.message);
              }
            }
          }
          if (events.length < LIMIT || !eventsRes.cursor) break;
          req = { cursor: eventsRes.cursor, endLedger: currentSeq + 1, filters, limit: LIMIT };
        }
      }
      await setCursor(currentSeq);
    }
  } catch (error) {
    console.error('[Indexer] Error polling RPC:', error.message);
  }
}

const isEntrypoint =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  const PORT = process.env.PORT || 3001;
  server.listen(PORT, async () => {
    console.log(`Backend server running on port ${PORT}`);
    startWorker();
    await checkSponsorBalance();
    await syncFactoryCampaigns();
    setInterval(checkSponsorBalance, 5 * 60 * 1000);
    const schedulePoll = () => {
      setTimeout(async () => {
        try {
          await pollEventsOnce();
        } finally {
          schedulePoll();
        }
      }, 5000);
    };
    schedulePoll();
    if (process.env.DISABLE_AGENT !== 'true') {
      if (!process.env.BACKEND_URL) {
        process.env.BACKEND_URL = `http://127.0.0.1:${PORT}`;
      }
      try {
        const { startAgentWorkers } = await import('../agent/index.js');
        startAgentWorkers();
        agentStarted = true;
      } catch (err) {
        console.warn('[Agent] Embedded agent workers failed to start:', err.message);
      }
    }
  });
}

export { app, server, io, handleContractEvent, pollEventsOnce, syncFactoryCampaigns };
