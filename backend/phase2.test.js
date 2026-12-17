// backend/phase2.test.js
// Tests for Phase 2: magic-byte upload sniffing, size/rate limits, manifest validation, and G5 sponsor allowlist.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TransactionBuilder,
  Contract,
  Account,
  Keypair,
  Networks,
  nativeToScVal,
} from '@stellar/stellar-sdk';
import {
  detectMimeFromBytes,
  validateManifestBody,
  MAX_UPLOAD_BYTES,
} from './ipfs.js';
import {
  ALLOWED_FUNCTIONS,
  isContractAllowed,
  validateInnerTx,
} from './sponsor.js';
import { createApp } from './server.js';
import { resetMemoryStore } from './store.js';

async function withServer(deps, fn) {
  resetMemoryStore();
  const app = createApp(deps);
  const srv = app.listen(0);
  await new Promise((resolve) => srv.once('listening', resolve));
  const { port } = srv.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
}

test('Upload MIME sniffing & HTTP limits', async (t) => {
  await t.test('detects PDF, PNG, JPEG strictly from magic bytes', () => {
    assert.equal(detectMimeFromBytes(Buffer.from('%PDF-1.7\n...')), 'application/pdf');
    assert.equal(
      detectMimeFromBytes(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])),
      'image/png'
    );
    assert.equal(detectMimeFromBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
    assert.equal(detectMimeFromBytes(Buffer.from('MZ\x90\x00fake exe')), null);
    assert.equal(detectMimeFromBytes(Buffer.from('<script>alert(1)</script>')), null);
  });

  await t.test('POST /api/upload rejects disguised file even with application/pdf Content-Type', async () => {
    await withServer(
      { addBufferToIpfs: async () => ({ cid: 'bafyfake', size: 10 }) },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/upload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/pdf', 'X-Filename': 'evil.pdf' },
          body: Buffer.from('NOT_A_REAL_PDF_MZ_EXECUTABLE'),
        });
        assert.equal(res.status, 400);
        const data = await res.json();
        assert.match(data.error, /Unsupported file type/i);
      }
    );
  });

  await t.test('POST /api/upload accepts valid PDF bytes and returns { cid, sha256, mime }', async () => {
    await withServer(
      { addBufferToIpfs: async () => ({ cid: 'bafkreipdf123', size: 12 }) },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/api/upload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'invoice.pdf' },
          body: Buffer.from('%PDF-1.4\nhello'),
        });
        assert.equal(res.status, 200);
        const data = await res.json();
        assert.equal(data.cid, 'bafkreipdf123');
        assert.equal(data.mime, 'application/pdf');
        assert.match(data.sha256, /^[a-f0-9]{64}$/);
      }
    );
  });

  await t.test('POST /api/upload enforces per-IP rate limit and 10 MB limit', async () => {
    assert.equal(MAX_UPLOAD_BYTES, 10 * 1024 * 1024);
    await withServer(
      {
        addBufferToIpfs: async () => ({ cid: 'bafkreipdf123', size: 9 }),
        uploadLimitPerMin: 2,
      },
      async (baseUrl) => {
        for (let i = 0; i < 2; i++) {
          const ok = await fetch(`${baseUrl}/api/upload`, {
            method: 'POST',
            body: Buffer.from('%PDF-1.4\n'),
          });
          assert.equal(ok.status, 200);
        }
        const blocked = await fetch(`${baseUrl}/api/upload`, {
          method: 'POST',
          body: Buffer.from('%PDF-1.4\n'),
        });
        assert.equal(blocked.status, 429);
      }
    );
  });
});

test('Manifest validation', async (t) => {
  const validManifest = {
    campaign: 'CAH6UXB25MDGOZMXTPTCA3ABFHUMYWOKTXGXNEBF2PZNUYXJKADALTUD',
    milestone: 0,
    files: [
      {
        cid: 'bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku',
        sha256: 'a'.repeat(64),
        name: 'invoice.pdf',
        mime: 'application/pdf',
        checklist_item: 'invoice',
      },
    ],
  };

  await t.test('accepts valid evidence manifest and metadata', () => {
    assert.deepEqual(validateManifestBody(validManifest), { valid: true, kind: 'evidence' });
    assert.deepEqual(
      validateManifestBody({
        title: 'Solar Microgrid',
        description: 'Phase 1 hardware',
        milestones: [
          { title: 'Hardware order', amount_bps: 10000, due: 1800000000, checklist: ['invoice'] },
        ],
      }),
      { valid: true, kind: 'metadata' }
    );
  });

  await t.test('rejects invalid sha256, extra keys, >10 files, and >50KB', () => {
    assert.equal(
      validateManifestBody({ ...validManifest, extra: true }).valid,
      false
    );
    assert.equal(
      validateManifestBody({
        ...validManifest,
        files: [{ ...validManifest.files[0], sha256: 'not-hex' }],
      }).valid,
      false
    );
    assert.equal(
      validateManifestBody({
        ...validManifest,
        files: Array(11).fill(validManifest.files[0]),
      }).valid,
      false
    );
    assert.equal(
      validateManifestBody({
        ...validManifest,
        files: [{ ...validManifest.files[0], checklist_item: 'x'.repeat(60000) }],
      }).valid,
      false
    );
  });

  await t.test('POST /api/upload/manifest rejects bad shape with 400 and pins valid manifest', async () => {
    await withServer(
      { addBufferToIpfs: async () => ({ cid: 'bafkreimanifest', size: 100 }) },
      async (baseUrl) => {
        const bad = await fetch(`${baseUrl}/api/upload/manifest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ campaign: 'C1', milestone: -1, files: [] }),
        });
        assert.equal(bad.status, 400);

        const good = await fetch(`${baseUrl}/api/upload/manifest`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(validManifest),
        });
        assert.equal(good.status, 200);
        const data = await good.json();
        assert.equal(data.cid, 'bafkreimanifest');
      }
    );
  });
});

test('Sponsor factory-aware allowlist (G5)', async (t) => {
  const factoryId = 'CB7IL2VZYRPTFF5QPKIS6RP6FG7U2GX64JFRDTVUJGVJ5673NCD2KB6R';
  const registeredCampaign = 'CAH6UXB25MDGOZMXTPTCA3ABFHUMYWOKTXGXNEBF2PZNUYXJKADALTUD';
  const rogueCampaign = 'CAN5OGOKMDLVUB6IF5WKRAWAKH3B4R4GSIW7PRD7ANWBVFN2QT7H6QE3';

  await t.test('ALLOWED_FUNCTIONS includes full Phase 1 set', () => {
    for (const fn of [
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
    ]) {
      assert.ok(ALLOWED_FUNCTIONS.includes(fn), `missing ${fn}`);
    }
  });

  await t.test('allows create_campaign on factory only and campaign fns on registered contracts', async () => {
    resetMemoryStore();
    assert.equal(await isContractAllowed(factoryId, 'create_campaign', { factoryId }), true);
    assert.equal(await isContractAllowed(registeredCampaign, 'create_campaign', { factoryId }), false);
    assert.equal(await isContractAllowed(factoryId, 'donate', { factoryId }), false);

    const allowed = await isContractAllowed(registeredCampaign, 'submit_milestone', {
      factoryId,
      queryFactory: async (id) => id === registeredCampaign,
    });
    assert.equal(allowed, true);

    const rejected = await isContractAllowed(rogueCampaign, 'donate', {
      factoryId,
      queryFactory: async (id) => id === registeredCampaign,
    });
    assert.equal(rejected, false);
  });

  await t.test('validateInnerTx rejects unknown function and unregistered contract', async () => {
    resetMemoryStore();
    const userKp = Keypair.random();
    const acct = new Account(userKp.publicKey(), '1');

    const buildTx = (contractId, fnName, args = []) => {
      const c = new Contract(contractId);
      const tx = new TransactionBuilder(acct, {
        fee: '10000',
        networkPassphrase: Networks.TESTNET,
      })
        .addOperation(c.call(fnName, ...args))
        .setTimeout(120)
        .build();
      tx.sign(userKp);
      return tx.toXDR();
    };

    // Unknown function
    await assert.rejects(
      () =>
        validateInnerTx(buildTx(registeredCampaign, 'withdraw'), userKp.publicKey(), {
          factoryId,
          queryFactory: async () => true,
          simulateTx: async () => {},
        }),
      /not allowed for gasless sponsorship/
    );

    // Unregistered contract
    await assert.rejects(
      () =>
        validateInnerTx(
          buildTx(rogueCampaign, 'veto', [
            nativeToScVal(userKp.publicKey(), { type: 'address' }),
            nativeToScVal(0, { type: 'u32' }),
          ]),
          userKp.publicKey(),
          {
            factoryId,
            queryFactory: async () => false,
            simulateTx: async () => {},
          }
        ),
      /not registered in the factory/
    );

    // Registered contract + allowed fn passes
    const validTx = await validateInnerTx(
      buildTx(registeredCampaign, 'release', [nativeToScVal(0, { type: 'u32' })]),
      userKp.publicKey(),
      {
        factoryId,
        queryFactory: async () => true,
        simulateTx: async () => {},
      }
    );
    assert.equal(validTx.source, userKp.publicKey());
  });
});
