// agent/backer.test.js
// Backer agent decisions, the tick loop with mocked chain/IPFS, and policy auth-entry signing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, Networks, Address, xdr, hash, nativeToScVal, scValToNative } from '@stellar/stellar-sdk';
import { decideBackerActions, reportRedFlags, runBackerTick, loadBackerPrefs } from './backer.js';
import { signPolicyAuthEntries, TESTNET_NATIVE_SAC } from './lib/stellar.js';

const XLM = 10_000_000;
const NOW = 1_000;
const prefs = { keywords: ['solar'], perCampaign: 50 * XLM, budget: 100 * XLM, minConfidence: 0.8, autoVeto: true };
const funding = (over = {}) => ({
  phase: 0,
  token: TESTNET_NATIVE_SAC,
  deadline: 2_000,
  goal: 1_000 * XLM,
  total_raised: 0,
  ...over,
});

test('backer decisions', async (t) => {
  await t.test('donates to matching campaigns within per-campaign and total budget', () => {
    const actions = decideBackerActions({
      prefs,
      nowSec: NOW,
      campaigns: [
        { id: 'C1', state: funding(), meta: { title: 'Solar pumps' } },
        { id: 'C2', state: funding(), meta: { title: 'Library books' } }, // no keyword match
        { id: 'C3', state: funding(), meta: { description: 'rooftop SOLAR' } },
        { id: 'C4', state: funding(), meta: { title: 'solar 3' } }, // budget already used up
      ],
    });
    assert.deepEqual(
      actions.map((a) => [a.campaignId, a.fn, a.amount]),
      [
        ['C1', 'donate', 50 * XLM],
        ['C3', 'donate', 50 * XLM],
      ]
    );
  });

  await t.test('skips campaigns already backed, past deadline, or fully funded; caps at what is still needed', () => {
    const actions = decideBackerActions({
      prefs,
      nowSec: NOW,
      campaigns: [
        { id: 'C1', state: funding(), meta: { title: 'solar' }, myDonation: 10 * XLM },
        { id: 'C2', state: funding({ deadline: NOW }), meta: { title: 'solar' } },
        { id: 'C3', state: funding({ total_raised: 1_000 * XLM }), meta: { title: 'solar' } },
        { id: 'C4', state: funding({ total_raised: 990 * XLM }), meta: { title: 'solar' } },
      ],
      spent: 10 * XLM,
    });
    assert.deepEqual(actions.map((a) => [a.campaignId, a.amount]), [['C4', 10 * XLM]]);
  });

  await t.test('skips funding campaigns that use a non-native token contract', () => {
    const actions = decideBackerActions({
      prefs,
      nowSec: NOW,
      campaigns: [
        { id: 'CFAKE', state: funding({ token: 'CFAKETOKEN' }), meta: { title: 'solar' } },
        { id: 'CREAL', state: funding(), meta: { title: 'solar' } },
      ],
    });
    assert.deepEqual(actions.map((a) => a.campaignId), ['CREAL']);
  });

  await t.test('vetoes an approved milestone in its window only when the report has red flags and it is a donor', () => {
    const active = { phase: 1, deadline: 0, goal: 0, total_raised: 0 };
    const ms = (idx, report, over = {}) => ({ idx, status: 3, window_end: NOW + 100, report, ...over });
    const clean = { approve: true, fraud_signals: [], confidence: 0.95 };
    const actions = decideBackerActions({
      prefs,
      nowSec: NOW,
      campaigns: [
        {
          id: 'C1',
          state: active,
          myDonation: XLM,
          milestones: [
            ms(0, clean),
            ms(1, { ...clean, fraud_signals: ['totals do not add up'] }),
            ms(2, { ...clean, confidence: 0.5 }),
            ms(3, null),
            ms(4, { ...clean, fraud_signals: ['x'] }, { window_end: NOW }), // window closed
            ms(5, { ...clean, fraud_signals: ['x'] }, { status: 5 }), // already released
          ],
        },
        { id: 'C2', state: active, myDonation: 0, milestones: [ms(0, null)] }, // not a donor
      ],
    });
    assert.deepEqual(
      actions.map((a) => [a.campaignId, a.fn, a.idx]),
      [
        ['C1', 'veto', 1],
        ['C1', 'veto', 2],
        ['C1', 'veto', 3],
      ]
    );
    assert.match(actions[0].reason, /totals do not add up/);
    assert.deepEqual(reportRedFlags(clean, 0.8), []);
  });

  await t.test('prefs come from env in XLM and are converted to stroops', () => {
    const p = loadBackerPrefs({ BACKER_KEYWORDS: ' Solar, water ', BACKER_PER_CAMPAIGN_XLM: '40', BACKER_BUDGET_XLM: '100' });
    assert.deepEqual(p.keywords, ['solar', 'water']);
    assert.equal(p.perCampaign, 40 * XLM);
    assert.equal(p.budget, 100 * XLM);
    assert.equal(p.autoVeto, true);
  });
});

test('runBackerTick reads chain + reports, acts, and survives an on-chain policy refusal', async () => {
  const sent = [];
  const results = await runBackerTick({
    account: 'CPOLICY',
    prefs,
    nowSec: NOW,
    listCampaigns: async () => ['C1', 'C2', 'CBROKEN'],
    getCampaignState: async (id) => {
      if (id === 'CBROKEN') throw new Error('rpc down');
      if (id === 'C1') return { ...funding(), meta_cid: 'meta1' };
      return { phase: 1, milestone_count: 1, meta_cid: 'meta2' };
    },
    getMilestone: async () => ({ status: 3, window_end: NOW + 60, report_cid: 'rep' }),
    fetchJson: async (cid) =>
      cid === 'meta1'
        ? { title: 'Solar' }
        : cid === 'rep'
          ? { approve: true, fraud_signals: ['invoice total mismatch'], confidence: 0.9 }
          : { title: 'Other' },
    getDonation: async (id) => (id === 'C2' ? 5 * XLM : 0),
    send: async (a) => {
      sent.push(a);
      if (a.fn === 'donate') throw new Error('Policy rejected donate: OverPeriodCap');
      return { txHash: 'tx_veto' };
    },
  });
  assert.deepEqual(
    sent.map((a) => [a.campaignId, a.fn]),
    [
      ['C1', 'donate'],
      ['C2', 'veto'],
    ]
  );
  assert.equal(sent[0].amount, 50 * XLM); // 100 budget - 5 already given, capped per campaign
  assert.equal(results[0].ok, false);
  assert.match(results[0].error, /OverPeriodCap/);
  assert.deepEqual([results[1].ok, results[1].txHash], [true, 'tx_veto']);
});

test('signPolicyAuthEntries signs only the policy account entries with an AccSignature over the auth preimage', async () => {
  const sessionKp = Keypair.random();
  const account = 'CCCQDFUTDL5U2OI3VDLW3BSQTWERNC5EEYGQUCQWDRAWHBQHDKCI6PL2';
  const campaign = 'CAH6UXB25MDGOZMXTPTCA3ABFHUMYWOKTXGXNEBF2PZNUYXJKADALTUD';
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(campaign).toScAddress(),
        functionName: 'donate',
        args: [nativeToScVal(account, { type: 'address' }), nativeToScVal(40n, { type: 'i128' })],
      })
    ),
    subInvocations: [],
  });
  const entryFor = (who) =>
    new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: new Address(who).toScAddress(),
          nonce: 42n,
          signatureExpirationLedger: 0,
          signature: xdr.ScVal.scvVoid(),
        })
      ),
      rootInvocation: invocation,
    });
  const sourceEntry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: invocation,
  });
  const v2Entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddressV2(
      new xdr.SorobanAddressCredentials({
        address: new Address(account).toScAddress(),
        nonce: 43n,
        signatureExpirationLedger: 0,
        signature: xdr.ScVal.scvVoid(),
      })
    ),
    rootInvocation: invocation,
  });
  const other = 'CAN5OGOKMDLVUB6IF5WKRAWAKH3B4R4GSIW7PRD7ANWBVFN2QT7H6QE3';
  const [mine, theirs, src, v2] = await signPolicyAuthEntries(
    [entryFor(account), entryFor(other), sourceEntry, v2Entry],
    sessionKp,
    account,
    1234,
    Networks.TESTNET
  );

  const creds = mine.credentials.address;
  assert.equal(creds.signatureExpirationLedger, 1234);
  // The struct must be a map with symbol keys (what #[contracttype] decodes), sorted.
  assert.deepEqual(
    creds.signature.map.map((e) => `${e.key.type}:${e.key.sym}`),
    ['scvSymbol:public_key', 'scvSymbol:signature']
  );
  const sig = scValToNative(creds.signature);
  assert.equal(Buffer.from(sig.public_key).toString('hex'), Buffer.from(sessionKp.rawPublicKey()).toString('hex'));

  const preimage = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(Buffer.from(Networks.TESTNET)),
      nonce: 42n,
      signatureExpirationLedger: 1234,
      invocation,
    })
  );
  assert.equal(sessionKp.verify(hash(preimage.toXDR()), Buffer.from(sig.signature)), true);
  assert.equal(theirs.credentials.address.signatureExpirationLedger, 0); // untouched
  assert.equal(src, sourceEntry);
  // V2 (CAP-71) credentials, which testnet RPC returns, are signed too (address-bound preimage).
  assert.equal(v2.credentials.addressV2.signatureExpirationLedger, 1234);
  assert.equal(v2.credentials.addressV2.signature.type, 'scvMap');
});
