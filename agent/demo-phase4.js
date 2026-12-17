// agent/demo-phase4.js
// The custom-account half of scripts/phase4-demo.sh (the stellar CLI cannot sign for a policy_account).
// Env: POLICY_ACCOUNT, CAMPAIGN_ID, OWNER_SECRET. Creates a session key, registers it with
// 50 XLM per tx / 100 XLM per day, donates 40 XLM (ok), tries 55 XLM (over the per-tx cap, refused by __check_auth),
// revokes the key and shows a further donation is refused.
import { Keypair, nativeToScVal } from '@stellar/stellar-sdk';
import { buildPolicyAccountTx, makeRpcServer } from './lib/stellar.js';

const XLM = 10_000_000n;
const { POLICY_ACCOUNT, CAMPAIGN_ID, OWNER_SECRET } = process.env;
if (!POLICY_ACCOUNT || !CAMPAIGN_ID || !OWNER_SECRET) {
  throw new Error('POLICY_ACCOUNT, CAMPAIGN_ID and OWNER_SECRET are required.');
}
const owner = Keypair.fromSecret(OWNER_SECRET);
const session = Keypair.random();
const rpcServer = makeRpcServer();
const addr = (a) => nativeToScVal(a, { type: 'address' });

async function submit(kp, contractId, fn, args) {
  const tx = await buildPolicyAccountTx(kp, POLICY_ACCOUNT, contractId, fn, args);
  const sent = await rpcServer.sendTransaction(tx);
  if (sent.status === 'ERROR') throw new Error(`${fn} send failed: ${JSON.stringify(sent.errorResult)}`);
  const res = await rpcServer.pollTransaction(sent.hash);
  if (res.status !== 'SUCCESS') throw new Error(`${fn} failed on-chain: ${res.status}`);
  return sent.hash;
}

async function expectRefused(label, fn) {
  try {
    await fn();
    throw new Error(`${label}: expected the policy to refuse, but it went through`);
  } catch (err) {
    if (err.message.includes('expected the policy to refuse')) throw err;
    // Only an enforcing-simulation auth failure is the policy; e.g. a balance error would not be.
    if (!err.message.startsWith('Policy rejected')) throw new Error(`${label}: failed for another reason: ${err.message}`);
    console.log(`${label}: refused as expected (${err.message.split('\n')[0].slice(0, 160)})`);
  }
}

const donate = (xlm) => [addr(POLICY_ACCOUNT), nativeToScVal(BigInt(xlm) * XLM, { type: 'i128' })];

console.log(`Session key ${session.publicKey()} (funding via friendbot so it can be a tx source)`);
const fb = await fetch(`https://friendbot.stellar.org?addr=${session.publicKey()}`);
if (!fb.ok) throw new Error(`friendbot failed: ${fb.status}`);

const policyFields = {
  allowed_fns: ['donate', 'veto'].map((s) => nativeToScVal(s, { type: 'symbol' })),
  allowed_contracts: null, // any campaign registered in the factory
  per_tx_cap: nativeToScVal(50n * XLM, { type: 'i128' }),
  period_cap: nativeToScVal(100n * XLM, { type: 'i128' }),
  period_secs: nativeToScVal(86_400, { type: 'u64' }),
  expires_at: nativeToScVal(Math.floor(Date.now() / 1000) + 7 * 86_400, { type: 'u64' }),
};
// #[contracttype] structs need symbol keys (nativeToScVal defaults to strings); entries are sorted.
const policy = nativeToScVal(policyFields, {
  type: Object.fromEntries(Object.keys(policyFields).map((k) => [k, ['symbol']])),
});
const sessionKey = nativeToScVal(session.rawPublicKey(), { type: 'bytes' });

console.log('add_agent (owner key) tx:', await submit(owner, POLICY_ACCOUNT, 'add_agent', [sessionKey, policy]));
console.log('donate 40 XLM (session key) tx:', await submit(session, CAMPAIGN_ID, 'donate', donate(40)));
await expectRefused('donate 55 XLM (cap 50)', () => submit(session, CAMPAIGN_ID, 'donate', donate(55)));
console.log('revoke_agent (owner key) tx:', await submit(owner, POLICY_ACCOUNT, 'revoke_agent', [sessionKey]));
await expectRefused('donate 10 XLM after revoke', () => submit(session, CAMPAIGN_ID, 'donate', donate(10)));
