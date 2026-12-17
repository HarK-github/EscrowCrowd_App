// backend/sponsor.js
// Validates an inner Soroban transaction XDR and wraps it in a FeeBumpTransaction
// signed by the backend sponsor account. Called by POST /api/sponsor-tx.

import {
  TransactionBuilder,
  Contract,
  Account,
  Keypair,
  Networks,
  StrKey,
  nativeToScVal,
  scValToNative,
  Address,
  rpc,
} from '@stellar/stellar-sdk';
import { isContractKnown, addKnownContract } from './store.js';

const RPC_URL = process.env.RPC_URL || 'https://soroban-testnet.stellar.org';
const NETWORK_PASSPHRASE = process.env.STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;

// Max fee the sponsor will pay for a single transaction.
const CEILING_STROOPS = 100_000_000;

// Max time-bound window allowed on the inner transaction (5 minutes).
const MAX_WINDOW_SEC = 5 * 60;

// Soroban function names the sponsor will cover (ARCHITECTURE §7).
export const ALLOWED_FUNCTIONS = [
  'create_campaign',
  'donate',
  'finalize',
  'submit_milestone',
  'attest',
  'expire_review',
  'veto',
  'release',
  'cancel_overdue',
  'refund',
];

/**
 * Returns the sponsor Keypair from SPONSOR_SECRET_KEY env var.
 */
export function getSponsorKeypair() {
  const secret = process.env.SPONSOR_SECRET_KEY;
  if (!secret || !secret.startsWith('S')) {
    throw new Error('SPONSOR_SECRET_KEY is not set or invalid. Cannot sponsor transactions.');
  }
  return Keypair.fromSecret(secret);
}

/**
 * Extracts the Soroban contract address as a C... strkey from an invokeHostFunction operation.
 */
export function extractContractId(op) {
  const ic = op.func.invokeContract;
  const scAddr = ic.contractAddress;
  const contractIdBytes = scAddr.contractId.value;
  return StrKey.encodeContract(contractIdBytes);
}

/**
 * Extracts the function name string from an invokeHostFunction operation.
 */
export function extractFunctionName(op) {
  const ic = op.func.invokeContract;
  return Buffer.from(ic.functionName.bytes).toString('utf8');
}

/**
 * Queries the factory contract via RPC simulation to check if `contractId` is registered.
 */
export async function queryFactoryForCampaign(contractId, factoryId, rpcUrl = RPC_URL) {
  if (!factoryId) return false;
  try {
    const rpcServer = new rpc.Server(rpcUrl);
    const factory = new Contract(factoryId);
    const dummy = new Account(Keypair.random().publicKey(), '0');
    const tx = new TransactionBuilder(dummy, {
      fee: '100',
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(
        factory.call(
          'get_campaign_metadata',
          nativeToScVal(contractId, { type: 'address' })
        )
      )
      .setTimeout(30)
      .build();

    const sim = await rpcServer.simulateTransaction(tx);
    return rpc.Api.isSimulationSuccess(sim);
  } catch {
    return false;
  }
}

/**
 * Checks whether (contractId, fnName) is allowed for fee sponsorship (G5):
 * - `create_campaign` is allowed only on `FACTORY_CONTRACT_ID`.
 * - Campaign functions are allowed only on contracts registered in `FACTORY_CONTRACT_ID`.
 */
export async function isContractAllowed(contractId, fnName, deps = {}) {
  const factoryId = deps.factoryId ?? process.env.FACTORY_CONTRACT_ID ?? '';
  if (!factoryId) {
    throw new Error('FACTORY_CONTRACT_ID is not configured on the sponsor.');
  }

  if (fnName === 'create_campaign') {
    return contractId === factoryId;
  }

  if (contractId === factoryId) {
    return false;
  }

  const checkCache = deps.isKnown ?? isContractKnown;
  if (await checkCache(contractId)) {
    return true;
  }

  const checkOnChain = deps.queryFactory ?? queryFactoryForCampaign;
  const registered = await checkOnChain(contractId, factoryId);
  if (registered) {
    const cacheAdd = deps.markKnown ?? addKnownContract;
    await cacheAdd(contractId);
    return true;
  }
  return false;
}

// A contract account (policy_account) may sign with address credentials, but only as the
// donor/backer named in the first argument of donate or veto. Everything else needs source-account auth.
export const CONTRACT_ACCOUNT_FNS = ['donate', 'veto'];

function credentialAddress(entry) {
  const c = entry?.credentials;
  if (c?.type === 'sorobanCredentialsSourceAccount') return null;
  if (c?.type === 'sorobanCredentialsAddress') return Address.fromScAddress(c.address.address).toString();
  if (c?.type === 'sorobanCredentialsAddressV2') return Address.fromScAddress(c.addressV2.address).toString();
  // Delegated credentials and anything unknown are refused rather than guessed at.
  throw new Error('Unexpected auth credential type in transaction. Only source-account auth is permitted, except a contract account signing as the donor of donate or veto.');
}

function validateAuthEntries(op, fnName) {
  for (const entry of op.auth || []) {
    const signer = credentialAddress(entry);
    if (signer === null) continue;
    const firstArg = op.func?.invokeContract?.args?.[0];
    let named = null;
    try {
      named = firstArg ? scValToNative(firstArg) : null;
    } catch {
      named = null;
    }
    if (!CONTRACT_ACCOUNT_FNS.includes(fnName) || !StrKey.isValidContract(signer) || signer !== named) {
      throw new Error(
        'Unexpected auth credential type in transaction. Only source-account auth is permitted, except a contract account signing as the donor of donate or veto.'
      );
    }
  }
}

/**
 * Validates the decoded inner transaction against the strict checklist,
 * then re-simulates it server-side to prevent drain attacks.
 */
export async function validateInnerTx(innerTxXdr, userAddress, deps = {}) {
  let innerTx;
  try {
    innerTx = TransactionBuilder.fromXdr(innerTxXdr, NETWORK_PASSPHRASE);
  } catch {
    throw new Error('Invalid transaction XDR: could not decode.');
  }

  // ① Exactly one operation
  if (innerTx.operations.length !== 1) {
    throw new Error(`Transaction must have exactly one operation (got ${innerTx.operations.length}).`);
  }

  const op = innerTx.operations[0];

  // ② Operation must be invokeHostFunction
  if (op.type !== 'invokeHostFunction') {
    throw new Error(`Operation must be invokeHostFunction (got "${op.type}").`);
  }

  // ③ Function name must be in allowlist
  let fnName;
  try {
    fnName = extractFunctionName(op);
  } catch {
    throw new Error('Could not extract function name from operation.');
  }
  if (!ALLOWED_FUNCTIONS.includes(fnName)) {
    throw new Error(`Function "${fnName}" is not allowed for gasless sponsorship.`);
  }

  // ④ Contract must be the factory (for create_campaign) or registered in the factory (G5)
  let contractId;
  try {
    contractId = extractContractId(op);
  } catch {
    throw new Error('Could not extract contract ID from operation.');
  }

  const allowed = await isContractAllowed(contractId, fnName, deps);
  if (!allowed) {
    throw new Error(`Contract "${contractId}" is not registered in the factory for "${fnName}".`);
  }

  // ⑤ Inner source account must match userAddress from the request body
  if (innerTx.source !== userAddress) {
    throw new Error('Inner transaction source account does not match the declared userAddress.');
  }

  // ⑥ Time bounds must exist and not be already expired
  const now = Math.floor(Date.now() / 1000);
  if (!innerTx.timeBounds || !innerTx.timeBounds.maxTime) {
    throw new Error('Transaction must include time bounds with a maxTime.');
  }
  const maxTime = Number(innerTx.timeBounds.maxTime);
  if (maxTime <= now) {
    throw new Error('Transaction time bounds have already expired. Please create a fresh transaction.');
  }

  // ⑦ Time window must not be too large (replay protection)
  if (maxTime - now > MAX_WINDOW_SEC) {
    throw new Error(`Transaction window too large. Maximum allowed is ${MAX_WINDOW_SEC / 60} minutes.`);
  }

  // ⑦b Inner fee must not exceed the ceiling
  if (Number(innerTx.fee) > CEILING_STROOPS) {
    throw new Error(
      `Declared fee ${innerTx.fee} stroops exceeds sponsorship ceiling of ${CEILING_STROOPS} stroops (10 XLM).`
    );
  }

  // ⑧ Auth entries — no unexpected sub-contract invocations
  validateAuthEntries(op, fnName);

  // Server-side re-simulation
  if (deps.simulateTx) {
    await deps.simulateTx(innerTx);
  } else {
    const rpcServer = new rpc.Server(RPC_URL);
    const simCheck = await rpcServer.simulateTransaction(innerTx);
    if (rpc.Api.isSimulationError(simCheck)) {
      throw new Error(`Transaction rejected by server-side simulation: ${simCheck.error}`);
    }
  }

  return innerTx;
}

/**
 * Builds and signs a FeeBumpTransaction wrapping the validated inner transaction.
 */
export function buildFeeBump(innerTx) {
  const sponsorKp = getSponsorKeypair();

  const feeBump = TransactionBuilder.buildFeeBumpTransaction(
    sponsorKp,
    String(innerTx.fee),
    innerTx,
    NETWORK_PASSPHRASE
  );

  feeBump.sign(sponsorKp);
  return feeBump;
}

export let sponsorAvailable = false;

export function setSponsorAvailable(val) {
  sponsorAvailable = val;
}

// ─── Rate Limiting ──────────────────────────────────────────────────────────
const rateLimitStore = new Map();
const WINDOW_MS = 60_000;

function getLimits() {
  return {
    maxPerIp: Number(process.env.SPONSOR_MAX_PER_IP || 5),
    maxPerWallet: Number(process.env.SPONSOR_MAX_PER_WALLET || 3),
  };
}

function getRateLimitWindow(key) {
  const now = Date.now();
  const timestamps = (rateLimitStore.get(key) || []).filter((t) => now - t < WINDOW_MS);
  // Drop idle keys so the map doesn't grow with every IP and wallet ever seen.
  if (timestamps.length === 0) rateLimitStore.delete(key);
  return timestamps;
}

export function checkRateLimit(req, walletAddress) {
  const { maxPerIp, maxPerWallet } = getLimits();
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';

  const ipWindow = getRateLimitWindow(`ip:${ip}`);
  if (ipWindow.length >= maxPerIp) {
    throw Object.assign(
      new Error(`Rate limit exceeded. Try again in a minute. (IP: ${ip})`),
      { status: 429 }
    );
  }

  const walletWindow = getRateLimitWindow(`wallet:${walletAddress}`);
  if (walletWindow.length >= maxPerWallet) {
    throw Object.assign(
      new Error(`Rate limit exceeded for this wallet. Try again in a minute.`),
      { status: 429 }
    );
  }

  const now = Date.now();
  ipWindow.push(now);
  rateLimitStore.set(`ip:${ip}`, ipWindow);
  walletWindow.push(now);
  rateLimitStore.set(`wallet:${walletAddress}`, walletWindow);
}
