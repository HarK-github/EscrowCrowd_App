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
  Operation,
  Address,
  xdr,
} from '@stellar/stellar-sdk';
import {
  detectMimeFromBytes,
  validateManifestBody,
  MAX_UPLOAD_BYTES,
  addBufferToIpfs,
  fetchBufferFromIpfs,
} from './ipfs.js';
import {
  ALLOWED_FUNCTIONS,
  isContractAllowed,
  validateInnerTx,
} from './sponsor.js';
import { createApp, pollEventsOnce, handleContractEvent } from './server.js';
import {
  resetMemoryStore,
  getCursor,
  setCursor,
  getDonors,
  getPendingVerifyJobs,
  addKnownContract,
  replaceKnownContracts,
  getKnownContracts,
} from './store.js';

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

  await t.test('upload_rejects_fake_type: POST /api/upload rejects disguised file even with application/pdf Content-Type', async () => {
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

  await t.test('upload_rate_limited: POST /api/upload enforces per-IP rate limit and 10 MB limit', async () => {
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

  await t.test('manifest_rejects_bad_shape: POST /api/upload/manifest rejects bad shape with 400 and pins valid manifest', async () => {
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

  await t.test('sponsor_rejects_unknown_fn + sponsor_rejects_unregistered: validateInnerTx rejects unknown function and unregistered contract', async () => {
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

test('indexer_resumes_from_cursor: polls from the saved ledger and only advances after a clean pass', async () => {
  resetMemoryStore();
  const campaign = 'CCETSULYUWUWL3R5UZL3LDKAZ346LWGJX5CBCC5K2ER7CB73O5JPVNWE';
  const seen = [];
  const requests = [];
  await setCursor(500); // as if the backend stopped after ledger 500

  await pollEventsOnce({
    targets: new Set([campaign]),
    factoryId: null,
    fetchLatestLedgerSeq: async () => 520,
    getHealth: async () => ({ oldestLedger: 1 }),
    getEvents: async (req) => {
      requests.push(req);
      return { events: [{ type: 'contract', id: 'e1' }, { type: 'contract', id: 'e2', inSuccessfulContractCall: false }] };
    },
    handleContractEvent: async (e) => seen.push(e.id),
  });
  assert.equal(requests[0].startLedger, 501);
  assert.deepEqual(seen, ['e1']); // events from failed calls are skipped
  assert.equal(await getCursor(), 520);

  // An RPC failure mid-pass must not move the cursor, so the next poll retries the same range.
  await pollEventsOnce({
    targets: new Set([campaign]),
    factoryId: null,
    fetchLatestLedgerSeq: async () => 540,
    getHealth: async () => ({ oldestLedger: 1 }),
    getEvents: async () => {
      throw new Error('RPC down');
    },
    handleContractEvent: async () => {},
  });
  assert.equal(await getCursor(), 520);
});

test('contract_account_auth: sponsor accepts a policy_account only as the donor of donate or veto', async () => {
  resetMemoryStore();
  const factoryId = 'CB7IL2VZYRPTFF5QPKIS6RP6FG7U2GX64JFRDTVUJGVJ5673NCD2KB6R';
  const campaign = 'CAH6UXB25MDGOZMXTPTCA3ABFHUMYWOKTXGXNEBF2PZNUYXJKADALTUD';
  const policyAccount = 'CCCQDFUTDL5U2OI3VDLW3BSQTWERNC5EEYGQUCQWDRAWHBQHDKCI6PL2';
  const otherAccount = 'CAN5OGOKMDLVUB6IF5WKRAWAKH3B4R4GSIW7PRD7ANWBVFN2QT7H6QE3';
  const sessionKp = Keypair.random();
  const deps = { factoryId, queryFactory: async () => true, simulateTx: async () => {} };

  const build = (fn, args, signer, v2 = false) => {
    const invocation = new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({ contractAddress: new Address(campaign).toScAddress(), functionName: fn, args })
      ),
      subInvocations: [],
    });
    const credentials = signer
      ? xdr.SorobanCredentials[v2 ? 'sorobanCredentialsAddressV2' : 'sorobanCredentialsAddress'](
          new xdr.SorobanAddressCredentials({
            address: new Address(signer).toScAddress(),
            nonce: xdr.Int64.fromString('1'),
            signatureExpirationLedger: 10,
            signature: xdr.ScVal.scvVoid(),
          })
        )
      : xdr.SorobanCredentials.sorobanCredentialsSourceAccount();
    const tx = new TransactionBuilder(new Account(sessionKp.publicKey(), '1'), {
      fee: '10000',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(
        Operation.invokeContractFunction({
          contract: campaign,
          function: fn,
          args,
          auth: [new xdr.SorobanAuthorizationEntry({ credentials, rootInvocation: invocation })],
        })
      )
      .setTimeout(120)
      .build();
    tx.sign(sessionKp);
    return tx.toXDR();
  };
  const donateArgs = (donor) => [nativeToScVal(donor, { type: 'address' }), nativeToScVal(10n, { type: 'i128' })];

  // The policy account signs as the donor it names: accepted.
  await validateInnerTx(build('donate', donateArgs(policyAccount), policyAccount), sessionKp.publicKey(), deps);
  // V2 (CAP-71) address credentials, which testnet RPC now returns, are treated the same way.
  await validateInnerTx(build('donate', donateArgs(policyAccount), policyAccount, true), sessionKp.publicKey(), deps);
  await assert.rejects(
    () => validateInnerTx(build('donate', donateArgs(otherAccount), policyAccount, true), sessionKp.publicKey(), deps),
    /Only source-account auth is permitted/
  );
  // Source-account auth still works as before.
  await validateInnerTx(build('donate', donateArgs(sessionKp.publicKey()), null), sessionKp.publicKey(), deps);
  // Signing for a different donor than the one named: rejected.
  await assert.rejects(
    () => validateInnerTx(build('donate', donateArgs(otherAccount), policyAccount), sessionKp.publicKey(), deps),
    /Only source-account auth is permitted/
  );
  // Address credentials on any other function: rejected.
  await assert.rejects(
    () =>
      validateInnerTx(
        build('refund', [nativeToScVal(policyAccount, { type: 'address' })], policyAccount),
        sessionKp.publicKey(),
        deps
      ),
    /Only source-account auth is permitted/
  );
});

test('indexer pages past 100 events and polls a campaign registered in the same pass', async () => {
  resetMemoryStore();
  const factory = 'CB7IL2VZYRPTFF5QPKIS6RP6FG7U2GX64JFRDTVUJGVJ5673NCD2KB6R';
  const fresh = 'CAH6UXB25MDGOZMXTPTCA3ABFHUMYWOKTXGXNEBF2PZNUYXJKADALTUD';
  const targets = new Set();
  const requests = [];
  const seen = [];
  await setCursor(700);
  const page = (prefix, n) => Array.from({ length: n }, (_, i) => ({ type: 'contract', id: `${prefix}${i}` }));

  await pollEventsOnce({
    factoryId: factory,
    targets,
    fetchLatestLedgerSeq: async () => 710,
    getHealth: async () => ({ oldestLedger: 1 }),
    getEvents: async (req) => {
      requests.push(req);
      const ids = req.filters[0].contractIds;
      if (ids.includes(factory)) return { events: [{ type: 'contract', id: 'reg' }] };
      if (!req.cursor) return { events: page('a', 100), cursor: 'c1' };
      return { events: page('b', 3), cursor: 'c2' };
    },
    handleContractEvent: async (e) => {
      seen.push(e.id);
      if (e.id === 'reg') targets.add(fresh); // what handleContractEvent does for a factory "reg"
    },
  });

  assert.equal(seen.length, 1 + 100 + 3);
  assert.deepEqual(requests.map((r) => r.filters[0].contractIds), [[factory], [fresh], [fresh]]);
  assert.equal(requests[1].startLedger, 701); // same window as the factory, not after the cursor
  assert.equal(requests[2].cursor, 'c1');
  assert.ok(requests.every((r) => r.endLedger === 711));
  assert.equal(await getCursor(), 710);
});

test('GET /api/ipfs/:cid never serves gateway-labelled HTML and sets nosniff', async () => {
  await withServer(
    {
      fetchBufferFromIpfs: async (cid) =>
        cid === 'bafyhtml'
          ? { buffer: Buffer.from('<script>alert(1)</script>'), contentType: 'text/html' }
          : { buffer: Buffer.from('%PDF-1.4 x'), contentType: 'text/html' },
    },
    async (base) => {
      const html = await fetch(`${base}/api/ipfs/bafyhtml`);
      assert.equal(html.headers.get('content-type'), 'application/octet-stream');
      assert.equal(html.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(html.headers.get('content-security-policy'), 'sandbox');
      const pdf = await fetch(`${base}/api/ipfs/bafypdf1`);
      assert.equal(pdf.headers.get('content-type'), 'application/pdf');
      assert.equal(pdf.headers.get('content-security-policy'), null);
    }
  );
});

test('internal endpoints: secret required when set; hash lookup returns the owning campaign', async () => {
  await withServer({ internalSecret: 's3cret' }, async (base) => {
    const sha = 'ab'.repeat(32);
    assert.equal((await fetch(`${base}/api/verify-jobs`)).status, 401);
    assert.equal((await fetch(`${base}/api/file-hashes/${sha}`, { headers: { 'X-Internal-Secret': 'nope' } })).status, 401);
    const hdr = { 'X-Internal-Secret': 's3cret', 'Content-Type': 'application/json' };
    const post = await fetch(`${base}/api/file-hashes`, { method: 'POST', headers: hdr, body: JSON.stringify({ sha256: sha, campaignId: 'C_SAME' }) });
    assert.equal(post.status, 200);
    const got = await (await fetch(`${base}/api/file-hashes/${sha}`, { headers: hdr })).json();
    assert.deepEqual(got, { exists: true, campaignId: 'C_SAME' });
  });
});

test('handleContractEvent decodes donate and ms_sub events (donor list + verify job)', async () => {
  resetMemoryStore();
  const campaign = 'CAH6UXB25MDGOZMXTPTCA3ABFHUMYWOKTXGXNEBF2PZNUYXJKADALTUD';
  const donor = Keypair.random().publicKey();
  const sym = (s) => nativeToScVal(s, { type: 'symbol' });
  const base = { type: 'contract', contractId: campaign, ledger: 10, txHash: 'h', ledgerClosedAt: 't' };

  await handleContractEvent({
    ...base,
    topic: [sym('donate'), nativeToScVal(donor, { type: 'address' })],
    value: nativeToScVal(25_000_000n, { type: 'i128' }),
  });
  assert.deepEqual(await getDonors(campaign), [donor]);

  await handleContractEvent({
    ...base,
    topic: [sym('ms_sub'), nativeToScVal(1, { type: 'u32' }), nativeToScVal(2, { type: 'u32' })],
    value: nativeToScVal('bafyevidence', { type: 'string' }),
  });
  const jobs = getPendingVerifyJobs();
  assert.equal(jobs.length, 1);
  assert.deepEqual(
    { campaignId: jobs[0].campaignId, idx: jobs[0].idx, round: jobs[0].round, evidenceCid: jobs[0].evidenceCid },
    { campaignId: campaign, idx: 1, round: 2, evidenceCid: 'bafyevidence' }
  );
});

test('POST /api/copilot/chat returns a draft, maps bad input to 400 and model failure to 502, and rate-limits', async () => {
  const walletAddress = Keypair.random().publicKey();
  const post = (baseUrl, body) =>
    fetch(`${baseUrl}/api/copilot/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ walletAddress, ...body }),
    });
  const badInput = Object.assign(new Error('Send between 1 and 12 messages.'), { code: 'BAD_INPUT' });
  let mode = 'ok';
  let seenOpts;
  await withServer(
    {
      copilotLimitPerMin: 3,
      chatDraft: async (messages, opts) => {
        seenOpts = opts;
        if (mode === 'bad') throw badInput;
        if (mode === 'llm') throw new Error('model down');
        return { reply: 'Plan ready.', draft: { title: messages[0].content } };
      },
    },
    async (baseUrl) => {
      const ok = await post(baseUrl, {
        messages: [{ role: 'user', content: 'Solar pump' }],
        campaignContext: { title: 'Pump' },
        currentDraft: { milestones: [] },
        callLlm: 'ignored',
      });
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { reply: 'Plan ready.', draft: { title: 'Solar pump' } });
      // Only the named fields reach the agent; nothing else in the body can override its deps.
      assert.deepEqual(Object.keys(seenOpts).sort(), ['campaignContext', 'currentDraft', 'documents']);

      mode = 'bad';
      assert.equal((await post(baseUrl, { messages: [] })).status, 400);
      mode = 'llm';
      const failed = await post(baseUrl, { messages: [{ role: 'user', content: 'x' }] });
      assert.equal(failed.status, 502);
      assert.doesNotMatch((await failed.json()).error, /model down/); // internal errors are not leaked
      assert.equal((await post(baseUrl, { messages: [] })).status, 429);
    }
  );
});

test('POST /api/copilot/chat requires a valid Stellar wallet address', async () => {
  const post = (baseUrl, body) =>
    fetch(`${baseUrl}/api/copilot/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }], ...body }),
    });
  await withServer(
    { copilotLimitPerMin: 10, chatDraft: async () => ({ mode: 'qa', reply: 'Hello.' }) },
    async (baseUrl) => {
      const missing = await post(baseUrl, {});
      assert.equal(missing.status, 401);
      assert.match((await missing.json()).error, /Connect a Stellar wallet/);
      assert.equal((await post(baseUrl, { walletAddress: 'GNOTAKEY' })).status, 401);
      assert.equal((await post(baseUrl, { walletAddress: 42 })).status, 401);
      const ok = await post(baseUrl, { walletAddress: Keypair.random().publicKey() });
      assert.equal(ok.status, 200);
      assert.deepEqual(await ok.json(), { mode: 'qa', reply: 'Hello.' });
    }
  );
});

test('addBufferToIpfs pins to Pinata when PINATA_JWT is set, else to the Kubo node', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    const pinata = String(url).includes('pinata');
    return { ok: true, json: async () => (pinata ? { IpfsHash: 'bafypinata', PinSize: 3 } : { Hash: 'bafykubo', Size: '3' }) };
  };
  try {
    process.env.PINATA_JWT = 'test-jwt';
    assert.deepEqual(await addBufferToIpfs(Buffer.from('abc'), 'a.txt'), { cid: 'bafypinata', size: 3 });
    assert.equal(calls[0].url, 'https://api.pinata.cloud/pinning/pinFileToIPFS');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer test-jwt');
    assert.equal(calls[0].init.body.get('pinataOptions'), '{"cidVersion":1}');

    delete process.env.PINATA_JWT;
    assert.deepEqual(await addBufferToIpfs(Buffer.from('abc'), 'a.txt', 'http://kubo'), { cid: 'bafykubo', size: 3 });
    assert.equal(calls[1].url, 'http://kubo/api/v0/add?cid-version=1&pin=true');
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.PINATA_JWT;
  }
});

test('campaign metadata accepts optional documents and rejects bad ones', () => {
  const meta = {
    title: 'Solar Pump',
    description: 'Irrigation',
    milestones: [{ title: 'Parts', amount_bps: 10000, due: 1000, checklist: ['invoice'] }],
  };
  const doc = { cid: 'bafydoc', sha256: 'a'.repeat(64), name: 'agreement.pdf', mime: 'application/pdf' };
  assert.deepEqual(validateManifestBody(meta), { valid: true, kind: 'metadata' });
  assert.deepEqual(validateManifestBody({ ...meta, documents: [doc] }), { valid: true, kind: 'metadata' });
  assert.equal(validateManifestBody({ ...meta, documents: [{ ...doc, mime: 'text/html' }] }).valid, false);
  assert.equal(validateManifestBody({ ...meta, documents: [{ ...doc, extra: 1 }] }).valid, false);
  assert.equal(validateManifestBody({ ...meta, documents: Array(6).fill(doc) }).valid, false);
  assert.equal(validateManifestBody({ ...meta, other: 1 }).valid, false);
});

test('fetchBufferFromIpfs refuses oversized Content-Length and oversized streamed bodies', async () => {
  const realFetch = globalThis.fetch;
  try {
    // Declared Content-Length over limit
    globalThis.fetch = async () => ({
      ok: true,
      headers: new Headers({ 'content-length': '2000', 'content-type': 'application/octet-stream' }),
      body: null,
    });
    await assert.rejects(
      () => fetchBufferFromIpfs('bafybig1', { maxBytes: 1000 }),
      (err) => err.code === 'IPFS_TOO_LARGE'
    );

    // Chunked stream exceeding limit without Content-Length header
    let cancelled = false;
    globalThis.fetch = async () => ({
      ok: true,
      headers: new Headers({ 'content-type': 'application/octet-stream' }),
      body: new ReadableStream({
        pull(controller) {
          controller.enqueue(new Uint8Array(600));
        },
        cancel() {
          cancelled = true;
        },
      }),
    });
    await assert.rejects(
      () => fetchBufferFromIpfs('bafybig2', { maxBytes: 1000 }),
      (err) => err.code === 'IPFS_TOO_LARGE'
    );
    assert.equal(cancelled, true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('pollEventsOnce clamps stale cursor to RPC oldestLedger and replaceKnownContracts drops stale IDs', async () => {
  resetMemoryStore();
  await addKnownContract('CSTALE');
  await replaceKnownContracts(['CFACTORY1']);
  assert.deepEqual(await getKnownContracts(), ['CFACTORY1']);

  await setCursor(100);
  const requests = [];
  await pollEventsOnce({
    targets: new Set(['CFACTORY1']),
    factoryId: null,
    fetchLatestLedgerSeq: async () => 5000,
    getHealth: async () => ({ oldestLedger: 4500 }),
    getEvents: async (req) => {
      requests.push(req);
      return { events: [] };
    },
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].startLedger, 4500);
  assert.equal(requests[0].endLedger, 5001);
  assert.equal(await getCursor(), 5000);
});
