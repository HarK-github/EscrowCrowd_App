// agent/lib/ipfs.js
// IPFS client using built-in fetch + FormData against Kubo RPC API / Gateway.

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

export async function addJsonToIpfs(obj, filename = 'report.json', apiUrl = getIpfsApiUrl()) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  const form = new FormData();
  form.append('file', new Blob([buf], { type: 'application/json' }), filename);

  const req = addRequest(form, apiUrl);
  const res = await fetch(req.url, req.init);

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`IPFS add failed (${res.status}): ${text || res.statusText}`);
  }
  const data = await res.json();
  if (!data?.[req.cidField]) throw new Error('IPFS add returned no CID');
  return data[req.cidField];
}

export async function fetchFromIpfs(
  cid,
  { gatewayUrl = getIpfsGatewayUrl(), apiUrl = getIpfsApiUrl(), timeoutMs = 120_000 } = {}
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const gwRes = await fetch(`${gatewayUrl}/${encodeURIComponent(cid)}`, {
      signal: controller.signal,
    });
    if (gwRes.ok) {
      return Buffer.from(await gwRes.arrayBuffer());
    }

    const catRes = await fetch(`${apiUrl}/api/v0/cat?arg=${encodeURIComponent(cid)}`, {
      method: 'POST',
      signal: controller.signal,
    });
    if (!catRes.ok) {
      throw new Error(`IPFS fetch failed (${catRes.status}) for ${cid}`);
    }
    return Buffer.from(await catRes.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJsonFromIpfs(cid, opts = {}) {
  const buf = await fetchFromIpfs(cid, opts);
  return JSON.parse(buf.toString('utf8'));
}
