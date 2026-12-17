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

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Sponsor rejected ${fnName} (${res.status})`);
  }
  return data;
}
