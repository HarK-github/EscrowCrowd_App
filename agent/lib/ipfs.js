// agent/lib/ipfs.js
// IPFS client using built-in fetch + FormData against Kubo RPC API / Gateway.

export function getIpfsApiUrl() {
  return (process.env.IPFS_API_URL || 'http://127.0.0.1:5001').replace(/\/+$/, '');
}

export function getIpfsGatewayUrl() {
  return (process.env.IPFS_GATEWAY_URL || 'http://127.0.0.1:8080/ipfs').replace(/\/+$/, '');
}

export async function addJsonToIpfs(obj, filename = 'report.json', apiUrl = getIpfsApiUrl()) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  const form = new FormData();
  form.append('file', new Blob([buf], { type: 'application/json' }), filename);

  const res = await fetch(`${apiUrl}/api/v0/add?cid-version=1&pin=true`, {
    method: 'POST',
    body: form,
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`IPFS add failed (${res.status}): ${text || res.statusText}`);
  }
  const data = await res.json();
  return data.Hash;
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
