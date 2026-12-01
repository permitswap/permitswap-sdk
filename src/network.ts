import { Networks } from "@stellar/stellar-sdk";

export type NetworkName = "testnet" | "mainnet";

export interface NetworkConfig {
  name: NetworkName;
  passphrase: string;
  rpcUrl: string;
}

// SDF runs a public testnet rpc. For mainnet bring your own provider.
export const TESTNET: NetworkConfig = {
  name: "testnet",
  passphrase: Networks.TESTNET,
  rpcUrl: "https://soroban-testnet.stellar.org",
};

export function mainnet(rpcUrl: string): NetworkConfig {
  return { name: "mainnet", passphrase: Networks.PUBLIC, rpcUrl };
}
