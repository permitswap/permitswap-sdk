import {
  Account,
  Address,
  Keypair,
  Networks,
  SorobanDataBuilder,
  StrKey,
  nativeToScVal,
  type Transaction,
} from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { PermitswapError } from "../src/errors.js";
import { Invoker, keypairSigner, xdrSigner } from "../src/tx.js";

const PASS = Networks.TESTNET;
const contract = StrKey.encodeContract(Keypair.random().rawPublicKey());
const hook = StrKey.encodeContract(Keypair.random().rawPublicKey());

interface Script {
  simulate?: object;
  send?: object;
  poll?: object;
}

function fakeServer(script: Script = {}) {
  const calls: string[] = [];
  const sent: Transaction[] = [];
  const server = {
    async getAccount(id: string) {
      calls.push("getAccount");
      return new Account(id, "100");
    },
    async simulateTransaction(_tx: Transaction) {
      calls.push("simulate");
      return (
        script.simulate ?? {
          id: "1",
          latestLedger: 1,
          events: [],
          minResourceFee: "100",
          // the raw shape the rpc sends, assembleTransaction reads it the same way
          transactionData: new SorobanDataBuilder().build().toXDR("base64"),
          results: [
            { auth: [], xdr: nativeToScVal(906n, { type: "i128" }).toXDR("base64") },
          ],
        }
      );
    },
    async sendTransaction(tx: Transaction) {
      calls.push("send");
      sent.push(tx);
      return script.send ?? { status: "PENDING", hash: "abc123" };
    },
    async pollTransaction(hash: string) {
      calls.push("poll");
      return (
        script.poll ?? {
          status: "SUCCESS",
          ledger: 42,
          returnValue: nativeToScVal(906n, { type: "i128" }),
          txHash: hash,
        }
      );
    },
  };
  return { server, calls, sent };
}

describe("Invoker", () => {
  it("simulates, signs, sends and waits, then hands back the return value", async () => {
    const kp = Keypair.random();
    const { server, calls, sent } = fakeServer();
    const inv = new Invoker(server as never, PASS, keypairSigner(kp));

    const res = await inv.invoke(contract, "swap", [new Address(kp.publicKey()).toScVal()]);

    expect(calls).toEqual(["getAccount", "simulate", "send", "poll"]);
    expect(res).toEqual({ hash: "abc123", ledger: 42, returnValue: 906n });
    expect(sent[0]?.signatures).toHaveLength(1);
    expect(sent[0]?.source).toBe(kp.publicKey());
  });

  it("stops at a failed simulation and names the hook that refused", async () => {
    const event = {
      toXdrObject: () => ({
        event: {
          contractId: StrKey.decodeContract(hook),
          body: { v0: { topics: [{ sym: { toString: () => "error" } }, { error: { contractCode: 2 } }] } },
        },
      }),
    };
    const { server, calls } = fakeServer({
      simulate: { id: "1", latestLedger: 1, error: "HostError: Error(Contract, #2)", events: [event] },
    });
    const inv = new Invoker(server as never, PASS, keypairSigner(Keypair.random()), { hook });

    const err = await inv.invoke(contract, "swap").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PermitswapError);
    expect((err as PermitswapError).contract).toBe("hook");
    expect(calls).toEqual(["getAccount", "simulate"]);
  });

  it("reports a rejected submission and a failed transaction", async () => {
    const kp = keypairSigner(Keypair.random());
    const rejected = fakeServer({ send: { status: "ERROR", hash: "dead" } });
    await expect(
      new Invoker(rejected.server as never, PASS, kp).invoke(contract, "swap"),
    ).rejects.toThrow("rejected");

    const failed = fakeServer({ poll: { status: "FAILED", ledger: 1 } });
    await expect(
      new Invoker(failed.server as never, PASS, kp).invoke(contract, "swap"),
    ).rejects.toThrow("ended as FAILED");
  });

  it("returns undefined for calls that return nothing", async () => {
    const { server } = fakeServer({ poll: { status: "SUCCESS", ledger: 7 } });
    const inv = new Invoker(server as never, PASS, keypairSigner(Keypair.random()));
    expect((await inv.invoke(contract, "add_liquidity")).returnValue).toBeUndefined();
  });
});

describe("signers", () => {
  it("a wallet signer round-trips through xdr", async () => {
    const kp = Keypair.random();
    const { server, sent } = fakeServer();
    let seenPassphrase = "";
    const wallet = xdrSigner(kp.publicKey(), PASS, async (txXdr, passphrase) => {
      seenPassphrase = passphrase;
      // the wallet signs what it was given and hands back xdr
      const { TransactionBuilder } = await import("@stellar/stellar-sdk");
      const tx = TransactionBuilder.fromXDR(txXdr, passphrase);
      (tx as Transaction).sign(kp);
      return tx.toXDR();
    });
    await new Invoker(server as never, PASS, wallet).invoke(contract, "swap");
    expect(seenPassphrase).toBe(PASS);
    expect(sent[0]?.signatures).toHaveLength(1);
  });

});
