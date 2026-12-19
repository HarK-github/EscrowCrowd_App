// backend/store.js
// Unified state/cache helper: uses IORedis when REDIS_URL is set,
// and falls back to an in-memory store when REDIS_URL is unset.
import IORedis from 'ioredis';

const REDIS_URL = process.env.REDIS_URL;

let redis = null;
if (REDIS_URL) {
  try {
    redis = new IORedis(REDIS_URL, { maxRetriesPerRequest: null });
    console.log('[Store] Connected to Redis');
  } catch (err) {
    console.warn('[Store] Redis init failed, using in-memory store:', err.message);
    redis = null;
  }
} else {
  console.log('[Store] Using in-memory fallback store (REDIS_URL unset)');
}

// In-memory state
const memCounters = new Map(); // key -> { count, expiresAt }
const memDonors = new Map(); // campaignId -> Set<string>
const memFileHashes = new Map(); // sha256 -> campaignId
const memContracts = new Set(); // factory-registered C... addresses
const memVerifyJobs = new Map(); // id -> job payload
let memCursor = 0;

export function getRedisClient() {
  return redis;
}

export async function incrWithExpiry(key, windowSecs) {
  if (redis) {
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, windowSecs);
    }
    return count;
  }
  const now = Date.now();
  const entry = memCounters.get(key);
  if (!entry || entry.expiresAt <= now) {
    const next = { count: 1, expiresAt: now + windowSecs * 1000 };
    memCounters.set(key, next);
    return 1;
  }
  entry.count += 1;
  return entry.count;
}

export async function getCursor() {
  if (redis) {
    const v = await redis.get('indexer:cursor');
    return v ? Number(v) : 0;
  }
  return memCursor;
}

export async function setCursor(ledger) {
  if (redis) {
    await redis.set('indexer:cursor', String(ledger));
    return;
  }
  memCursor = Number(ledger);
}

export async function addDonor(campaignId, donor) {
  if (!campaignId || !donor) return;
  if (redis) {
    await redis.sadd(`donors:${campaignId}`, donor);
    return;
  }
  if (!memDonors.has(campaignId)) {
    memDonors.set(campaignId, new Set());
  }
  memDonors.get(campaignId).add(donor);
}

export async function getDonors(campaignId) {
  if (redis) {
    return await redis.smembers(`donors:${campaignId}`);
  }
  return Array.from(memDonors.get(campaignId) || []);
}

export async function getFileHashCampaign(sha256) {
  const key = sha256.toLowerCase();
  if (redis) {
    return await redis.hget('file_hashes', key);
  }
  return memFileHashes.get(key) || null;
}

export async function markFileHash(sha256, campaignId) {
  const key = sha256.toLowerCase();
  if (redis) {
    await redis.hset('file_hashes', key, campaignId);
    return;
  }
  memFileHashes.set(key, campaignId);
}

export async function isContractKnown(contractId) {
  if (redis) {
    return (await redis.sismember('factory:contracts', contractId)) === 1;
  }
  return memContracts.has(contractId);
}

export async function addKnownContract(contractId) {
  if (!contractId) return;
  if (redis) {
    await redis.sadd('factory:contracts', contractId);
    return;
  }
  memContracts.add(contractId);
}

export async function replaceKnownContracts(contractIds) {
  const valid = [...new Set(contractIds.filter(Boolean))];
  if (redis) {
    const pipeline = redis.multi();
    pipeline.del('factory:contracts');
    if (valid.length > 0) {
      pipeline.sadd('factory:contracts', ...valid);
    }
    await pipeline.exec();
    return;
  }
  memContracts.clear();
  for (const id of valid) {
    memContracts.add(id);
  }
}

export async function getKnownContracts() {
  if (redis) {
    return await redis.smembers('factory:contracts');
  }
  return Array.from(memContracts);
}

export function addPendingVerifyJob(job) {
  if (!job?.id) return;
  memVerifyJobs.set(job.id, job);
}

export function getPendingVerifyJobs() {
  return Array.from(memVerifyJobs.values());
}

export function ackPendingVerifyJob(id) {
  return memVerifyJobs.delete(id);
}

export function resetMemoryStore() {
  memCounters.clear();
  memDonors.clear();
  memFileHashes.clear();
  memContracts.clear();
  memVerifyJobs.clear();
  memCursor = 0;
}
