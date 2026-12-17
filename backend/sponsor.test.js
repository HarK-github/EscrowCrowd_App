// backend/sponsor.test.js
// Tests for the gasless sponsor flow.
// Run with: node --test sponsor.test.js
// Uses node:test + node:assert (no extra deps).

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TransactionBuilder, Contract, Account, Keypair, Networks, Operation, Asset, nativeToScVal } from '@stellar/stellar-sdk';
import { checkRateLimit, validateInnerTx } from './sponsor.js';

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Minimal fake Express req object with a given IP.
 */
function fakeReq(ip = '1.2.3.4') {
  return { ip, socket: { remoteAddress: ip } };
}

/**
 * Reset the rate-limit store between tests by re-importing a fresh module.
 * Since Node caches modules, we monkey-patch via the store Map directly.
 * In practice, each test run starts with an empty process so this is fine.
 */

// ─── rateLimit.js tests ──────────────────────────────────────────────────────

describe('checkRateLimit', () => {
  it('allows requests within limits', () => {
    const req = fakeReq('10.0.0.1');
    assert.doesNotThrow(() => checkRateLimit(req, 'GABC1'));
  });

  it('blocks the 6th request from the same IP within a minute', () => {
    const req = fakeReq('10.0.0.2');
    for (let i = 0; i < 5; i++) {
      checkRateLimit(req, `GABC${i}`); // different wallets, same IP
    }
    assert.throws(
      () => checkRateLimit(req, 'GABC_NEW'),
      { message: /Rate limit exceeded/ }
    );
  });

  it('blocks the 4th request from the same wallet within a minute', () => {
    const wallet = 'GWALLET_SHARED';
    for (let i = 0; i < 3; i++) {
      checkRateLimit(fakeReq(`10.0.1.${i}`), wallet); // different IPs, same wallet
    }
    assert.throws(
      () => checkRateLimit(fakeReq('10.0.1.99'), wallet),
      { message: /Rate limit exceeded for this wallet/ }
    );
  });

  it('attaches status 429 to the thrown error', () => {
    const req = fakeReq('10.0.0.3');
    for (let i = 0; i < 5; i++) checkRateLimit(req, `GW${i}`);
    try {
      checkRateLimit(req, 'GW_EXTRA');
      assert.fail('Should have thrown');
    } catch (e) {
      assert.equal(e.status, 429);
    }
  });
});

// ─── sponsor.js validation tests ────────────────────────────────────────────
// These tests exercise validateInnerTx's structural checks by verifying that
// the function correctly parses and rejects invalid XDR payloads.
// Real validateInnerTx calls; the factory lookup and RPC re-simulation are injected.

describe('XDR validation rules', () => {
  const campaign = 'CAH6UXB25MDGOZMXTPTCA3ABFHUMYWOKTXGXNEBF2PZNUYXJKADALTUD';
  // isKnown/markKnown are stubbed so the module's registry cache can't leak between tests.
  const deps = {
    factoryId: 'CB7IL2VZYRPTFF5QPKIS6RP6FG7U2GX64JFRDTVUJGVJ5673NCD2KB6R',
    queryFactory: async () => true,
    isKnown: async () => false,
    markKnown: async () => {},
    simulateTx: async () => {},
  };
  const kp = Keypair.random();
  const nowSec = () => Math.floor(Date.now() / 1000);
  const donateOp = (fn = 'donate') =>
    new Contract(campaign).call(fn, nativeToScVal(kp.publicKey(), { type: 'address' }), nativeToScVal(1n, { type: 'i128' }));
  const build = ({ ops = [donateOp()], fee = '10000', timeBounds = { minTime: 0, maxTime: nowSec() + 120 } } = {}) => {
    const b = new TransactionBuilder(new Account(kp.publicKey(), '1'), { fee, networkPassphrase: Networks.TESTNET, timebounds: timeBounds });
    ops.forEach((op) => b.addOperation(op));
    const tx = b.build();
    tx.sign(kp);
    return tx.toXDR();
  };
  const rejects = (xdr, re, user = kp.publicKey()) => assert.rejects(() => validateInnerTx(xdr, user, deps), re);

  it('accepts a well-formed donate', async () => {
    const tx = await validateInnerTx(build(), kp.publicKey(), deps);
    assert.equal(tx.source, kp.publicKey());
  });

  it('rejects non-invokeHostFunction operations', () =>
    rejects(build({ ops: [Operation.payment({ destination: kp.publicKey(), asset: Asset.native(), amount: '1' })] }), /must be invokeHostFunction/));

  it('rejects transactions with more than one operation', () =>
    rejects(build({ ops: [donateOp(), donateOp()] }), /exactly one operation \(got 2\)/));

  it('rejects expired time bounds', () =>
    rejects(build({ timeBounds: { minTime: 0, maxTime: nowSec() - 60 } }), /already expired/));

  it('rejects time windows larger than 5 minutes', () =>
    rejects(build({ timeBounds: { minTime: 0, maxTime: nowSec() + 600 } }), /window too large/));

  it('rejects fees above the sponsorship ceiling', () =>
    rejects(build({ fee: '200000000' }), /exceeds sponsorship ceiling/));

  it('rejects inner source mismatch', () =>
    rejects(build(), /does not match the declared userAddress/, Keypair.random().publicKey()));

  it('rejects function names not in the allowlist', () =>
    rejects(build({ ops: [donateOp('withdraw')] }), /not allowed for gasless sponsorship/));

  it('rejects contracts not registered in the factory', () =>
    assert.rejects(
      () => validateInnerTx(build(), kp.publicKey(), { ...deps, queryFactory: async () => false }),
      /not registered in the factory/
    ));
});
