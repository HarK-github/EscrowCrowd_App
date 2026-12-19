// agent/lib/stellar.js
// Soroban read helpers, unsigned XDR builders, and sponsored transaction submission.
import {
  TransactionBuilder,
  Contract,
  Account,
  Keypair,
  Horizon,
  Networks,
  nativeToScVal,
  scValToNative,
  xdr,
  rpc,
  Address,
  Operation,
  authorizeEntry,
} from '@stellar/stellar-sdk';

export const RPC_URL = process.env.RPC_URL || 'https://soroban-testnet.stellar.org';
export const HORIZON_URL = process.env.HORIZON_URL || 'https://horizon-testnet.stellar.org';
export const NETWORK_PASSPHRASE =
  process.env.STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
export const TESTNET_NATIVE_SAC =
  process.env.NATIVE_SAC_ID || 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

export function getBackendUrl() {
  return (process.env.BACKEND_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');
}

export function getFactoryId() {
  const id = process.env.FACTORY_CONTRACT_ID;
  if (!id) throw new Error('FACTORY_CONTRACT_ID is not set.');
  return id;
}

export function makeRpcServer() {
  return new rpc.Server(RPC_URL);
}

export function makeHorizonServer() {
  return new Horizon.Server(HORIZON_URL);
}

function dummyAccount() {
  return new Account(Keypair.random().publicKey(), '0');
}

export async function simulateRead(contractId, fnName, args = []) {
  const rpcServer = makeRpcServer();
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(dummyAccount(), {
    fee: '100',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(fnName, ...args))
    .setTimeout(30)
    .build();

  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Simulation error (${contractId}.${fnName}): ${sim.error}`);
  }
  return scValToNative(sim.result.retval);
}

export async function listFactoryCampaigns(factoryId = getFactoryId(), offset = 0, limit = 100) {
  return await simulateRead(factoryId, 'get_all_campaigns', [
    nativeToScVal(offset, { type: 'u32' }),
    nativeToScVal(limit, { type: 'u32' }),
  ]);
}

export async function getCampaignMetadata(campaignId, factoryId = getFactoryId()) {
  return await simulateRead(factoryId, 'get_campaign_metadata', [
    nativeToScVal(campaignId, { type: 'address' }),
  ]);
}

export async function getCampaignState(campaignId) {
  return await simulateRead(campaignId, 'get_campaign_state', []);
}

export async function getMilestone(campaignId, idx) {
  return await simulateRead(campaignId, 'get_milestone', [nativeToScVal(idx, { type: 'u32' })]);
}

export async function getMilestoneSpec(campaignId, idx) {
  return await simulateRead(campaignId, 'get_milestone_spec', [
    nativeToScVal(idx, { type: 'u32' }),
  ]);
}

export async function buildUnsignedContractCall(sourceAddress, contractId, fnName, args = []) {
  const horizonServer = makeHorizonServer();
  const rpcServer = makeRpcServer();
  const account = await horizonServer.loadAccount(sourceAddress);
  const contract = new Contract(contractId);

  let tx = new TransactionBuilder(account, {
    fee: '100',
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(fnName, ...args))
    .setTimeout(4 * 60)
    .build();

  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Simulation failed (${fnName}): ${sim.error}`);
  }
  tx = rpc.assembleTransaction(tx, sim).build();
  return tx.toXDR();
}

export async function buildUnsignedCreateCampaignXdr({
  factoryId = getFactoryId(),
  creator,
  token = TESTNET_NATIVE_SAC,
  goalStroops,
  deadline,
  milestones,
  verifiers,
  vetoWindowSecs,
  metaCid,
}) {
  const milestonesScVal = xdr.ScVal.scvVec(
    milestones.map((m) =>
      xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('amount_bps'),
          val: nativeToScVal(m.amount_bps, { type: 'u32' }),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('due'),
          val: nativeToScVal(m.due, { type: 'u64' }),
        }),
      ])
    )
  );
  const verifiersScVal = xdr.ScVal.scvVec(
    verifiers.map((v) => nativeToScVal(v, { type: 'address' }))
  );

  return await buildUnsignedContractCall(creator, factoryId, 'create_campaign', [
    nativeToScVal(creator, { type: 'address' }),
    nativeToScVal(token, { type: 'address' }),
    nativeToScVal(BigInt(goalStroops), { type: 'i128' }),
    nativeToScVal(deadline, { type: 'u64' }),
    milestonesScVal,
    verifiersScVal,
    nativeToScVal(vetoWindowSecs, { type: 'u64' }),
    nativeToScVal(metaCid, { type: 'string' }),
  ]);
}

export async function buildUnsignedDonationXdr(campaignId, donor, amountStroops) {
  return await buildUnsignedContractCall(donor, campaignId, 'donate', [
    nativeToScVal(donor, { type: 'address' }),
    nativeToScVal(BigInt(amountStroops), { type: 'i128' }),
  ]);
}

export async function buildUnsignedVetoXdr(campaignId, donor, idx) {
  return await buildUnsignedContractCall(donor, campaignId, 'veto', [
    nativeToScVal(donor, { type: 'address' }),
    nativeToScVal(idx, { type: 'u32' }),
  ]);
}

export async function buildUnsignedRefundXdr(campaignId, donor, sourceAddress = donor) {
  return await buildUnsignedContractCall(sourceAddress, campaignId, 'refund', [
    nativeToScVal(donor, { type: 'address' }),
  ]);
}

/**
 * Builds, simulates, signs as `signerKp`, and submits via the backend fee sponsor.
 */
export async function signAndSponsorTx(signerKp, contractId, fnName, args = [], backendUrl = getBackendUrl()) {
  const xdrStr = await buildUnsignedContractCall(signerKp.publicKey(), contractId, fnName, args);
  const tx = TransactionBuilder.fromXdr(xdrStr, NETWORK_PASSPHRASE);
  tx.sign(signerKp);

  const res = await fetch(`${backendUrl}/api/sponsor-tx`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      innerTxXdr: tx.toXDR(),
      userAddress: signerKp.publicKey(),
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Sponsor rejected ${fnName} (${res.status})`);
  }
  return data;
}

// #[contracttype] structs are maps with symbol keys; nativeToScVal would default to string keys.
export function accSignatureScVal(publicKey, signature) {
  return nativeToScVal(
    { public_key: Buffer.from(publicKey), signature: Buffer.from(signature) },
    { type: { public_key: ['symbol', 'bytes'], signature: ['symbol', 'bytes'] } }
  );
}

/**
 * Signs every auth entry made out to `accountId` (a policy_account contract) with `signerKp`.
 * The signature is the contract's `AccSignature { public_key, signature }` over the SDK-built
 * authorisation preimage, which is what `__check_auth` verifies. Other entries pass through.
 */
export async function signPolicyAuthEntries(entries, signerKp, accountId, validUntilLedger, networkPassphrase = NETWORK_PASSPHRASE) {
  const signer = async (_preimage, payload) => ({
    signatureScVal: accSignatureScVal(signerKp.rawPublicKey(), signerKp.sign(Buffer.from(payload))),
  });
  return Promise.all(
    entries.map((entry) => {
      // Testnet RPC now returns V2 (CAP-71) address credentials; authorizeEntry handles both.
      const c = entry.credentials;
      const addr = c?.type === 'sorobanCredentialsAddress' ? c.address : c?.type === 'sorobanCredentialsAddressV2' ? c.addressV2 : null;
      const mine = addr !== null && Address.fromScAddress(addr.address).toString() === accountId;
      return mine ? authorizeEntry(entry, signer, validUntilLedger, networkPassphrase) : entry;
    })
  );
}

/**
 * Builds a call authorised by a policy_account through `signerKp` (an agent session key, or the
 * owner key for add_agent / revoke_agent). `signerKp`'s own G-account is the transaction source.
 * Returns the signed transaction, ready to sponsor or submit.
 */
export async function buildPolicyAccountTx(signerKp, accountId, contractId, fnName, args) {
  const rpcServer = makeRpcServer();
  const loaded = await makeHorizonServer().loadAccount(signerKp.publicKey());
  const contract = new Contract(contractId);
  // build() bumps the account's sequence, so every build starts from a fresh copy.
  const build = (op) =>
    new TransactionBuilder(new Account(loaded.accountId(), loaded.sequenceNumber()), {
      fee: '100',
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(op)
      .setTimeout(4 * 60)
      .build();

  // 1. Recording simulation: learn which auth entries (with nonces) the call needs.
  const first = await rpcServer.simulateTransaction(build(contract.call(fnName, ...args)));
  if (rpc.Api.isSimulationError(first)) throw new Error(`Simulation failed (${fnName}): ${first.error}`);
  const { sequence } = await rpcServer.getLatestLedger();
  const auth = await signPolicyAuthEntries(first.result?.auth ?? [], signerKp, accountId, sequence + 60);

  // 2. Enforcing simulation with the signed entries, so the footprint covers __check_auth's reads.
  const signedOp = Operation.invokeContractFunction({ contract: contractId, function: fnName, args, auth });
  const second = await rpcServer.simulateTransaction(build(signedOp));
  if (rpc.Api.isSimulationError(second)) throw new Error(`Policy rejected ${fnName}: ${second.error}`);
  const tx = rpc.assembleTransaction(build(signedOp), second).build();
  tx.sign(signerKp);
  return tx;
}

/** Sends a policy_account call through the fee sponsor, so the agent needs no XLM. */
export async function signAndSponsorAsPolicyAccount(sessionKp, accountId, campaignId, fnName, args, backendUrl = getBackendUrl()) {
  const tx = await buildPolicyAccountTx(sessionKp, accountId, campaignId, fnName, args);
  const res = await fetch(`${backendUrl}/api/sponsor-tx`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ innerTxXdr: tx.toXDR(), userAddress: sessionKp.publicKey() }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Sponsor rejected ${fnName} (${res.status})`);
  return data;
}
