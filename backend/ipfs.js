// backend/ipfs.js
// IPFS Kubo RPC helper + magic-byte sniffing + manifest validation.
import crypto from 'node:crypto';

export const ALLOWED_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
]);

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_MANIFEST_BYTES = 50 * 1024; // 50 KB

const EVIDENCE_FILE_KEYS = new Set(['cid', 'sha256', 'name', 'mime', 'checklist_item']);
const EVIDENCE_MANIFEST_KEYS = new Set(['campaign', 'milestone', 'files']);
const CAMPAIGN_META_KEYS = new Set(['title', 'description', 'milestones']);
const META_MILESTONE_KEYS = new Set(['title', 'amount_bps', 'due', 'checklist']);
const META_DOCUMENT_KEYS = new Set(['cid', 'sha256', 'name', 'mime']);
export const MAX_CAMPAIGN_DOCUMENTS = 5;

/**
 * Sniffs MIME type strictly from magic bytes (ignoring Content-Type).
 * Supports PDF (%PDF-), PNG (89 50 4E 47 0D 0A 1A 0A), JPEG (FF D8 FF).
 */
export function detectMimeFromBytes(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return null;

  // %PDF-
  if (
    buf.length >= 5 &&
    buf[0] === 0x25 &&
    buf[1] === 0x50 &&
    buf[2] === 0x44 &&
    buf[3] === 0x46 &&
    buf[4] === 0x2d
  ) {
    return 'application/pdf';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }

  return null;
}

export function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function hasExactKeys(obj, allowedSet) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const keys = Object.keys(obj);
  if (keys.length !== allowedSet.size) return false;
  return keys.every((k) => allowedSet.has(k));
}

function isNonEmptyString(v, maxLen = 500) {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= maxLen;
}

/**
 * Validates either an evidence manifest or a campaign metadata JSON payload.
 * Returns { valid: true, kind: 'evidence' | 'metadata' } or { valid: false, error: string }.
 */
export function validateManifestBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { valid: false, error: 'Body must be a JSON object.' };
  }

  const serialized = JSON.stringify(body);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_MANIFEST_BYTES) {
    return { valid: false, error: 'Manifest exceeds 50 KB limit.' };
  }

  // Case 1: Evidence manifest { campaign, milestone, files }
  if ('files' in body || 'campaign' in body) {
    if (!hasExactKeys(body, EVIDENCE_MANIFEST_KEYS)) {
      return { valid: false, error: 'Evidence manifest must contain exact fields: campaign, milestone, files.' };
    }
    if (!isNonEmptyString(body.campaign, 100)) {
      return { valid: false, error: 'Invalid campaign ID.' };
    }
    if (!Number.isInteger(body.milestone) || body.milestone < 0) {
      return { valid: false, error: 'Milestone index must be a non-negative integer.' };
    }
    if (!Array.isArray(body.files) || body.files.length < 1 || body.files.length > 10) {
      return { valid: false, error: 'Manifest must include between 1 and 10 files.' };
    }

    for (let i = 0; i < body.files.length; i++) {
      const f = body.files[i];
      if (!hasExactKeys(f, EVIDENCE_FILE_KEYS)) {
        return { valid: false, error: `File entry ${i} must have exact fields: cid, sha256, name, mime, checklist_item.` };
      }
      if (!isNonEmptyString(f.cid, 100)) {
        return { valid: false, error: `File entry ${i} has invalid cid.` };
      }
      if (typeof f.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(f.sha256)) {
        return { valid: false, error: `File entry ${i} sha256 must be 64 hex characters.` };
      }
      if (!isNonEmptyString(f.name, 255)) {
        return { valid: false, error: `File entry ${i} has invalid name.` };
      }
      if (!ALLOWED_MIMES.has(f.mime)) {
        return { valid: false, error: `File entry ${i} has disallowed mime type.` };
      }
      if (!isNonEmptyString(f.checklist_item, 120)) {
        return { valid: false, error: `File entry ${i} has invalid checklist_item.` };
      }
    }

    return { valid: true, kind: 'evidence' };
  }

  // Case 2: Campaign metadata { title, description, milestones, documents? }
  const { documents, ...core } = body;
  if (!hasExactKeys(core, CAMPAIGN_META_KEYS)) {
    return { valid: false, error: 'Metadata must contain exact fields: title, description, milestones (documents optional).' };
  }
  if (documents !== undefined) {
    if (!Array.isArray(documents) || documents.length > MAX_CAMPAIGN_DOCUMENTS) {
      return { valid: false, error: `Documents must be an array of at most ${MAX_CAMPAIGN_DOCUMENTS} files.` };
    }
    for (let i = 0; i < documents.length; i++) {
      const d = documents[i];
      if (
        !hasExactKeys(d, META_DOCUMENT_KEYS) ||
        !isNonEmptyString(d.cid, 100) ||
        typeof d.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/i.test(d.sha256) ||
        !isNonEmptyString(d.name, 255) ||
        !ALLOWED_MIMES.has(d.mime)
      ) {
        return { valid: false, error: `Document ${i} must have a valid cid, sha256, name and PDF/PNG/JPEG mime.` };
      }
    }
  }
  if (!isNonEmptyString(body.title, 200)) {
    return { valid: false, error: 'Invalid campaign title.' };
  }
  if (typeof body.description !== 'string' || body.description.length > 5000) {
    return { valid: false, error: 'Invalid campaign description.' };
  }
  if (!Array.isArray(body.milestones) || body.milestones.length < 1 || body.milestones.length > 20) {
    return { valid: false, error: 'Metadata must include between 1 and 20 milestones.' };
  }
  for (let i = 0; i < body.milestones.length; i++) {
    const m = body.milestones[i];
    if (!hasExactKeys(m, META_MILESTONE_KEYS)) {
      return { valid: false, error: `Milestone ${i} must have exact fields: title, amount_bps, due, checklist.` };
    }
    if (!isNonEmptyString(m.title, 200)) {
      return { valid: false, error: `Milestone ${i} title is required.` };
    }
    if (!Number.isInteger(m.amount_bps) || m.amount_bps <= 0) {
      return { valid: false, error: `Milestone ${i} amount_bps must be positive.` };
    }
    if (!Number.isInteger(m.due) || m.due <= 0) {
      return { valid: false, error: `Milestone ${i} due must be a positive timestamp.` };
    }
    if (!Array.isArray(m.checklist) || m.checklist.length < 1 || m.checklist.some((c) => !isNonEmptyString(c, 120))) {
      return { valid: false, error: `Milestone ${i} checklist must be a non-empty array of strings.` };
    }
  }

  return { valid: true, kind: 'metadata' };
}

export function getIpfsApiUrl() {
  return (process.env.IPFS_API_URL || 'http://127.0.0.1:5001').replace(/\/+$/, '');
}

export function getIpfsGatewayUrl() {
  return (process.env.IPFS_GATEWAY_URL || 'http://127.0.0.1:8080/ipfs').replace(/\/+$/, '');
}

// Pinata (hosted IPFS): used for uploads when PINATA_JWT, or PINATA_API_KEY + PINATA_API_SECRET, is set.
const PINATA_PIN_URL = 'https://api.pinata.cloud/pinning/pinFileToIPFS';
export function pinataHeaders(env = process.env) {
  const jwt = env.PINATA_JWT?.trim();
  if (jwt) return { Authorization: `Bearer ${jwt}` };
  const key = env.PINATA_API_KEY?.trim();
  const secret = env.PINATA_API_SECRET?.trim();
  if (key && secret) {
    return { pinata_api_key: key, pinata_secret_api_key: secret };
  }
  return null;
}

// Returns { url, init, cidField } for either Pinata or the Kubo RPC add endpoint.
function addRequest(form, apiUrl) {
  const headers = pinataHeaders();
  if (headers) {
    form.append('pinataOptions', JSON.stringify({ cidVersion: 1 }));
    return { url: PINATA_PIN_URL, init: { method: 'POST', headers, body: form }, cidField: 'IpfsHash', sizeField: 'PinSize' };
  }
  return { url: `${apiUrl}/api/v0/add?cid-version=1&pin=true`, init: { method: 'POST', body: form }, cidField: 'Hash', sizeField: 'Size' };
}

/**
 * Pins raw bytes via the Kubo RPC API (`POST /api/v0/add?cid-version=1&pin=true`).
 */
export async function addBufferToIpfs(buf, filename = 'file', apiUrl = getIpfsApiUrl()) {
  const form = new FormData();
  form.append('file', new Blob([buf]), filename);

  const req = addRequest(form, apiUrl);
  let res;
  try {
    res = await fetch(req.url, req.init);
  } catch (err) {
    const cause = err?.cause?.code || err?.cause?.message || '';
    throw new Error(cause ? `${err.message} (${cause})` : err.message, { cause: err });
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`IPFS add failed (${res.status}): ${text || res.statusText}`);
  }

  const data = await res.json();
  if (!data?.[req.cidField]) {
    throw new Error('IPFS add returned no CID');
  }
  return { cid: data[req.cidField], size: Number(data[req.sizeField] || buf.length) };
}

/**
 * Fetches content by CID from the configured gateway (with Kubo /api/v0/cat fallback).
 */
export async function fetchBufferFromIpfs(
  cid,
  { gatewayUrl = getIpfsGatewayUrl(), apiUrl = getIpfsApiUrl(), timeoutMs = 15_000 } = {}
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const gwRes = await fetch(`${gatewayUrl}/${encodeURIComponent(cid)}`, {
      signal: controller.signal,
    });
    if (gwRes.ok) {
      const contentType = gwRes.headers.get('content-type') || 'application/octet-stream';
      const arrayBuf = await gwRes.arrayBuffer();
      return { buffer: Buffer.from(arrayBuf), contentType };
    }

    const catRes = await fetch(`${apiUrl}/api/v0/cat?arg=${encodeURIComponent(cid)}`, {
      method: 'POST',
      signal: controller.signal,
    });
    if (!catRes.ok) {
      throw new Error(`IPFS fetch failed (${catRes.status})`);
    }
    const arrayBuf = await catRes.arrayBuffer();
    return { buffer: Buffer.from(arrayBuf), contentType: 'application/octet-stream' };
  } finally {
    clearTimeout(timer);
  }
}
