// agent/lib/ipfs.js
// Shared IPFS client using built-in fetch + FormData against Pinata or Kubo RPC API / Gateway.

export const MAX_IPFS_FETCH_BYTES = 10 * 1024 * 1024; // 10 MB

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

// Returns { url, init, cidField, sizeField } for either Pinata or the Kubo RPC add endpoint.
function addRequest(form, apiUrl) {
  const headers = pinataHeaders();
  if (headers) {
    form.append('pinataOptions', JSON.stringify({ cidVersion: 1 }));
    return { url: PINATA_PIN_URL, init: { method: 'POST', headers, body: form }, cidField: 'IpfsHash', sizeField: 'PinSize' };
  }
  return { url: `${apiUrl}/api/v0/add?cid-version=1&pin=true`, init: { method: 'POST', body: form }, cidField: 'Hash', sizeField: 'Size' };
}

async function readBodyWithLimit(res, maxBytes, cid) {
  const clHeader = res.headers?.get?.('content-length');
  if (clHeader !== null && clHeader !== undefined && clHeader !== '') {
    const declared = Number(clHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel?.().catch(() => {});
      throw Object.assign(new Error(`IPFS object exceeds ${maxBytes} byte limit (${cid})`), { code: 'IPFS_TOO_LARGE' });
    }
  }

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        total += chunk.length;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw Object.assign(new Error(`IPFS object exceeds ${maxBytes} byte limit (${cid})`), { code: 'IPFS_TOO_LARGE' });
        }
        chunks.push(chunk);
      }
      return Buffer.concat(chunks, total);
    } finally {
      reader.releaseLock?.();
    }
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) {
    throw Object.assign(new Error(`IPFS object exceeds ${maxBytes} byte limit (${cid})`), { code: 'IPFS_TOO_LARGE' });
  }
  return buf;
}

/**
 * Pins raw bytes via Pinata or the Kubo RPC API (`POST /api/v0/add?cid-version=1&pin=true`).
 */
export async function addBufferToIpfs(buf, filename = 'file', apiUrl = getIpfsApiUrl(), contentType) {
  const form = new FormData();
  const blob = contentType ? new Blob([buf], { type: contentType }) : new Blob([buf]);
  form.append('file', blob, filename);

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

export async function addJsonToIpfs(obj, filename = 'report.json', apiUrl = getIpfsApiUrl()) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  const { cid } = await addBufferToIpfs(buf, filename, apiUrl, 'application/json');
  return cid;
}

/**
 * Fetches content by CID from the configured gateway (with Kubo /api/v0/cat fallback),
 * refusing responses larger than `maxBytes` (default 10 MB).
 */
export async function fetchBufferFromIpfs(
  cid,
  {
    gatewayUrl = getIpfsGatewayUrl(),
    apiUrl = getIpfsApiUrl(),
    timeoutMs = 15_000,
    maxBytes = MAX_IPFS_FETCH_BYTES,
  } = {}
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const gwRes = await fetch(`${gatewayUrl}/${encodeURIComponent(cid)}`, {
      signal: controller.signal,
    });
    if (gwRes.ok) {
      const contentType = gwRes.headers?.get?.('content-type') || 'application/octet-stream';
      const buffer = await readBodyWithLimit(gwRes, maxBytes, cid);
      return { buffer, contentType };
    }

    const catRes = await fetch(`${apiUrl}/api/v0/cat?arg=${encodeURIComponent(cid)}`, {
      method: 'POST',
      signal: controller.signal,
    });
    if (!catRes.ok) {
      throw new Error(`IPFS fetch failed (${catRes.status}) for ${cid}`);
    }
    const buffer = await readBodyWithLimit(catRes, maxBytes, cid);
    return { buffer, contentType: 'application/octet-stream' };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchFromIpfs(cid, opts = {}) {
  const { buffer } = await fetchBufferFromIpfs(cid, { timeoutMs: 120_000, ...opts });
  return buffer;
}

export async function fetchJsonFromIpfs(cid, opts = {}) {
  const buf = await fetchFromIpfs(cid, opts);
  return JSON.parse(buf.toString('utf8'));
}
