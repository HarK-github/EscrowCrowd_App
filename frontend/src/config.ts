import { Horizon, rpc } from '@stellar/stellar-sdk';

export const FACTORY_CONTRACT_ID =
  import.meta.env.VITE_FACTORY_CONTRACT_ID || 'CB7IL2VZYRPTFF5QPKIS6RP6FG7U2GX64JFRDTVUJGVJ5673NCD2KB6R';

export const CROWDFUND_CONTRACT_ID =
  import.meta.env.VITE_CONTRACT_ID || 'CAH6UXB25MDGOZMXTPTCA3ABFHUMYWOKTXGXNEBF2PZNUYXJKADALTUD';

export const CONTRACT_ID = CROWDFUND_CONTRACT_ID;

export const TESTNET_NATIVE_SAC = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

export const DEFAULT_VERIFIER_ADDRESS =
  import.meta.env.VITE_VERIFIER_ADDRESS || 'GBOG3VX3WOENLCKKZ4KAMOQN3MY4R55MDHIHZNASCHXU3Q627FMIJL7D';

export const BACKEND_URL = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/+$/, '');
export const IPFS_GATEWAY_URL = (
  import.meta.env.VITE_IPFS_GATEWAY_URL || 'http://127.0.0.1:8080/ipfs'
).replace(/\/+$/, '');

export const getIpfsViewUrl = (cid: string): string =>
  BACKEND_URL
    ? `${BACKEND_URL}/api/ipfs/${encodeURIComponent(cid)}`
    : `${IPFS_GATEWAY_URL}/${encodeURIComponent(cid)}`;

export const NETWORK_LABEL = 'Stellar Testnet';
export const NETWORK_PASSPHRASE =
  import.meta.env.VITE_STELLAR_NETWORK_PASSPHRASE || 'Test SDF Network ; September 2015';

export const RPC_URL =
  import.meta.env.VITE_STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org:443';

export const HORIZON_URL =
  import.meta.env.VITE_STELLAR_HORIZON_URL || 'https://horizon-testnet.stellar.org';

export const VERIFIED_TRANSACTIONS = {
  crowdfundDeployTx: '93e4b3b2fc78ef5bfd1bf4cd31364c0f1c1cf63cb3164767c9c547780957168a',
  phase1FactoryDeployTx: '0445e79b566c17b4c23c9374901d6635ff2a3cb6a9044d0d17b8da8d8551cacf',
};

export const getExplorerContractUrl = (contractId: string): string =>
  `https://stellar.expert/explorer/testnet/contract/${contractId}`;

export const getExplorerTxUrl = (txHash: string): string =>
  `https://stellar.expert/explorer/testnet/tx/${txHash}`;

export const getExplorerAccountUrl = (accountId: string): string =>
  `https://stellar.expert/explorer/testnet/account/${accountId}`;

export const rpcServer = new rpc.Server(RPC_URL);
export const server = new Horizon.Server(HORIZON_URL);
