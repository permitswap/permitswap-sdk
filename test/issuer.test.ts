import {
  Account,
  Asset,
  Keypair,
  Networks,
  SorobanDataBuilder,
  StrKey,
  nativeToScVal,
  scValToNative,
  type Transaction,
  type xdr,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  AUTH_CLAWBACK_ENABLED,
  AUTH_REQUIRED,
  AUTH_REVOCABLE,
  assetContractId,
  clawback,
  ensureAssetContract,
  mint,
  setAuthorization,
  setUpRegulatedIssuer,
  trustAsset,
} from "../src/issuer.js";
import { Invoker, keypairSigner } from "../src/tx.js";

const PASS = Networks.TESTNET;
const issuerKey = Keypair.random();
const RWA = new Asset("RWA", issuerKey.publicKey());
const SAC = assetContractId(RWA, PASS);
const holder = Keypair.random().publicKey();

// a fake rpc that records the transactions it was asked to send
function fakeNetwork() {
  const sent: Transaction[] = [];
  const server = {
    async getAccount(id: string) {
      return new Account(id, "10");
    },
    async simulateTransaction() {
      return {
        id: "1",
        latestLedger: 1,
        events: [],
        minResourceFee: "100",
        transactionData: new SorobanDataBuilder().build().toXDR("base64"),
        results: [{ auth: [], xdr: nativeToScVal(null).toXDR("base64") }],
      };
    },
    async sendTransaction(tx: Transaction) {
      sent.push(tx);
      return { status: "PENDING", hash: `h${sent.length}` };
    },
    async pollTransaction() {
      return { status: "SUCCESS", ledger: 3 };
    },
  };
  return { sent, invoker: new Invoker(server as never, PASS, keypairSigner(issuerKey)) };
}

type Op = { type: string; [k: string]: unknown };

describe("issuer setup", () => {
  it("sets required, revocable and clawback together", async () => {
    const { sent, invoker } = fakeNetwork();
    await setUpRegulatedIssuer(invoker);
    const op = sent[0]?.operations[0] as Op;
    expect(op.type).toBe("setOptions");
    expect(op["setFlags"]).toBe(AUTH_REQUIRED | AUTH_REVOCABLE | AUTH_CLAWBACK_ENABLED);
    expect(AUTH_REQUIRED | AUTH_REVOCABLE | AUTH_CLAWBACK_ENABLED).toBe(11);
  });

  it("opens a trustline from the holder's side", async () => {
    const { sent, invoker } = fakeNetwork();
    await trustAsset(invoker, RWA);
    const op = sent[0]?.operations[0] as Op;
    expect(op.type).toBe("changeTrust");
    expect((op["line"] as Asset).getCode()).toBe("RWA");
  });
});

describe("asset contract", () => {
  it("derives the contract id for the asset", () => {
    expect(StrKey.isValidContract(SAC)).toBe(true);
    expect(SAC).toBe(RWA.contractId(PASS));
  });

  it("deploys it only when it is missing", async () => {
    const { sent, invoker } = fakeNetwork();
    const missing = { call: async () => Promise.reject(new Error("missing")) };
    expect(await ensureAssetContract(invoker, missing as never, RWA, PASS)).toEqual({
      contractId: SAC,
      deployed: true,
    });
    expect(sent).toHaveLength(1);

    const present = { call: async () => "RWA" };
    expect((await ensureAssetContract(invoker, present as never, RWA, PASS)).deployed).toBe(false);
    expect(sent).toHaveLength(1);
  });
});

describe("authorization and supply", () => {
  function recorder() {
    const calls: { contract: string; method: string; args: unknown[] }[] = [];
    const issuer = {
      signer: keypairSigner(issuerKey),
      async invoke(contract: string, method: string, args: xdr.ScVal[] = []) {
        calls.push({ contract, method, args: args.map((a) => scValToNative(a)) });
        return { hash: "h", ledger: 1, returnValue: undefined };
      },
      submit: async () => ({ hash: "h", ledger: 1, returnValue: undefined }),
      deployAssetContract: async () => ({ hash: "h", ledger: 1, returnValue: undefined }),
    };
    return { calls, issuer };
  }

  it("authorizes and revokes through the asset contract", async () => {
    const { calls, issuer } = recorder();
    await setAuthorization(issuer as never, SAC, holder, true);
    await setAuthorization(issuer as never, SAC, holder, false);
    expect(calls).toEqual([
      { contract: SAC, method: "set_authorized", args: [holder, true] },
      { contract: SAC, method: "set_authorized", args: [holder, false] },
    ]);
  });

  it("mints and claws back in the smallest unit", async () => {
    const { calls, issuer } = recorder();
    await mint(issuer as never, SAC, holder, 10_000_000n);
    await clawback(issuer as never, SAC, holder, 2_500_000n);
    expect(calls).toEqual([
      { contract: SAC, method: "mint", args: [holder, 10_000_000n] },
      { contract: SAC, method: "clawback", args: [holder, 2_500_000n] },
    ]);
  });
});
