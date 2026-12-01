import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { parseDeployment } from "../src/deployments.js";
import { TESTNET, mainnet } from "../src/network.js";

const contract = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const hash = "ab".repeat(32);

const good = () => ({
  network: "testnet",
  factory: contract(),
  sac_auth_hook: contract(),
  pool_wasm_hash: hash,
  lp_token_wasm_hash: hash,
});

describe("parseDeployment", () => {
  it("reads what the deploy script writes", () => {
    const raw = good();
    expect(parseDeployment(raw)).toEqual({
      network: "testnet",
      factory: raw.factory,
      sacAuthHook: raw.sac_auth_hook,
      poolWasmHash: hash,
      lpTokenWasmHash: hash,
    });
  });

  it("rejects an account id where a contract id belongs", () => {
    const raw = { ...good(), factory: Keypair.random().publicKey() };
    expect(() => parseDeployment(raw)).toThrow("deployment.factory");
  });

  it("rejects malformed hashes and missing fields", () => {
    expect(() => parseDeployment({ ...good(), pool_wasm_hash: "xyz" })).toThrow(
      "pool_wasm_hash",
    );
    const { network: _n, ...rest } = good();
    expect(() => parseDeployment(rest)).toThrow("network");
    expect(() => parseDeployment(null)).toThrow("object");
  });
});

describe("networks", () => {
  it("knows the testnet passphrase and takes a mainnet rpc from the caller", () => {
    expect(TESTNET.passphrase).toBe("Test SDF Network ; September 2015");
    const m = mainnet("https://rpc.example");
    expect(m.passphrase).toBe("Public Global Stellar Network ; September 2015");
    expect(m.rpcUrl).toBe("https://rpc.example");
  });
});
