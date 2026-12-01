import { StrKey } from "@stellar/stellar-sdk";

/** What `scripts/deploy.sh` in permitswap-contracts writes. */
export interface Deployment {
  network: string;
  factory: string;
  sacAuthHook: string;
  poolWasmHash: string;
  lpTokenWasmHash: string;
}

const HASH = /^[0-9a-f]{64}$/;

function contractId(value: unknown, field: string): string {
  if (typeof value !== "string" || !StrKey.isValidContract(value)) {
    throw new Error(`deployment.${field} is not a contract id`);
  }
  return value;
}

function wasmHash(value: unknown, field: string): string {
  if (typeof value !== "string" || !HASH.test(value)) {
    throw new Error(`deployment.${field} is not a 32 byte hex hash`);
  }
  return value;
}

export function parseDeployment(raw: unknown): Deployment {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("deployment must be an object");
  }
  const r = raw as Record<string, unknown>;
  if (typeof r["network"] !== "string") {
    throw new Error("deployment.network is missing");
  }
  return {
    network: r["network"],
    factory: contractId(r["factory"], "factory"),
    sacAuthHook: contractId(r["sac_auth_hook"], "sac_auth_hook"),
    poolWasmHash: wasmHash(r["pool_wasm_hash"], "pool_wasm_hash"),
    lpTokenWasmHash: wasmHash(r["lp_token_wasm_hash"], "lp_token_wasm_hash"),
  };
}
