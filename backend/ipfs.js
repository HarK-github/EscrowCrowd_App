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

export {
  MAX_IPFS_FETCH_BYTES,
  getIpfsApiUrl,
  getIpfsGatewayUrl,
  pinataHeaders,
  addBufferToIpfs,
  fetchBufferFromIpfs,
} from '../agent/lib/ipfs.js';
