import { Keypair, StrKey, scValToNative, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  diagnoseAddLiquidity,
  diagnoseLpTransfer,
  diagnoseRemoveLiquidity,
  diagnoseSwap,
  isAuthorized,
} from "../src/authorization.js";

const cid = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const acct = () => Keypair.random().publicKey();
const POOL = cid();
const RWA = cid();
const USD = cid();
const HOOK = cid();

// per token, who the issuer has authorized
function world(
  cleared: Record<string, string[]>,
  poolIsCleared = true,
  hookHasView = true,
  noTrustline: string[] = [],
) {
  return {
    async call(contract: string, method: string, args: xdr.ScVal[] = []) {
      if (method === "config") {
        return { token_a: RWA, token_b: USD, lp_token: cid(), hook: HOOK, fee_bps: 30 };
      }
      if (method === "authorized") {
        const who = String(scValToNative(args[0]!));
        // what the asset contract does for an account that never opened a trustline
        if (noTrustline.includes(who)) throw new Error("HostError: Error(Contract, #13)");
        return (cleared[contract] ?? []).includes(String(scValToNative(args[0]!)));
      }
      if (method === "pool_cleared") {
        if (!hookHasView) throw new Error("no such function");
        return poolIsCleared;
      }
      throw new Error(`unexpected read ${method}`);
    },
  };
}

describe("isAuthorized", () => {
  it("reads the asset contract's list", async () => {
    const ok = acct();
    const r = world({ [RWA]: [ok] });
    expect(await isAuthorized(r as never, RWA, ok)).toBe(true);
    expect(await isAuthorized(r as never, RWA, acct())).toBe(false);
  });
});

describe("diagnoseSwap", () => {
  it("passes for a cleared sender and recipient", async () => {
    const bob = acct();
    const r = world({ [USD]: [bob], [RWA]: [bob] });
    const d = await diagnoseSwap(r as never, POOL, { sender: bob, recipient: bob, tokenIn: USD });
    expect(d).toEqual({ ok: true, problems: [] });
  });

  it("only asks the sender about what they pay with and the recipient about what they get", async () => {
    const bob = acct();
    const mallory = acct();
    // bob is cleared on usd only, mallory on nothing
    const r = world({ [USD]: [bob] });
    const d = await diagnoseSwap(r as never, POOL, { sender: bob, recipient: mallory, tokenIn: USD });
    expect(d.ok).toBe(false);
    expect(d.problems.map((p) => [p.code, p.address, p.token])).toEqual([
      ["RECIPIENT_NOT_AUTHORIZED", mallory, RWA],
    ]);

    const d2 = await diagnoseSwap(r as never, POOL, { sender: mallory, recipient: bob, tokenIn: RWA });
    // bob is cleared on usd, so receiving usd is fine, mallory paying rwa is not
    expect(d2.problems.map((p) => p.code)).toEqual(["SENDER_NOT_AUTHORIZED"]);
  });

  it("flags a foreign token and a pool still waiting for the issuer", async () => {
    const bob = acct();
    const r = world({ [USD]: [bob], [RWA]: [bob] }, false);
    expect(
      (await diagnoseSwap(r as never, POOL, { sender: bob, recipient: bob, tokenIn: cid() })).problems[0]
        ?.code,
    ).toBe("UNKNOWN_TOKEN");
    const d = await diagnoseSwap(r as never, POOL, { sender: bob, recipient: bob, tokenIn: USD });
    expect(d.problems.map((p) => p.code)).toEqual(["POOL_NOT_CLEARED"]);
  });

  it("stays quiet about the pool when the hook has no pool_cleared view", async () => {
    const bob = acct();
    const r = world({ [USD]: [bob], [RWA]: [bob] }, false, false);
    expect((await diagnoseSwap(r as never, POOL, { sender: bob, recipient: bob, tokenIn: USD })).ok).toBe(
      true,
    );
  });
});

describe("liquidity and shares", () => {
  it("deposit and withdrawal need both parties cleared on both assets", async () => {
    const alice = acct();
    const mallory = acct();
    const r = world({ [RWA]: [alice], [USD]: [alice] });

    expect(
      (await diagnoseAddLiquidity(r as never, POOL, { provider: alice, lpRecipient: alice })).ok,
    ).toBe(true);
    const d = await diagnoseAddLiquidity(r as never, POOL, { provider: alice, lpRecipient: mallory });
    expect(d.problems.map((p) => [p.code, p.token])).toEqual([
      ["RECIPIENT_NOT_AUTHORIZED", RWA],
      ["RECIPIENT_NOT_AUTHORIZED", USD],
    ]);

    const w = await diagnoseRemoveLiquidity(r as never, POOL, { owner: mallory, recipient: alice });
    expect(w.problems.every((p) => p.code === "SENDER_NOT_AUTHORIZED")).toBe(true);
    expect(w.problems).toHaveLength(2);
  });

  it("an lp transfer to an uncleared wallet is blocked even though no asset moves", async () => {
    const alice = acct();
    const mallory = acct();
    const r = world({ [RWA]: [alice], [USD]: [alice] });
    const d = await diagnoseLpTransfer(r as never, POOL, { from: alice, to: mallory });
    expect(d.ok).toBe(false);
    expect(d.problems[0]?.message).toContain("recipient");
    expect((await diagnoseLpTransfer(r as never, POOL, { from: alice, to: alice })).ok).toBe(true);
  });
});

describe("a wallet with no trustline", () => {
  it("is reported as a problem instead of throwing", async () => {
    const bob = acct();
    const fresh = acct();
    const r = world({ [USD]: [bob], [RWA]: [bob] }, true, true, [fresh]);
    const d = await diagnoseSwap(r as never, POOL, { sender: fresh, recipient: bob, tokenIn: USD });
    expect(d.ok).toBe(false);
    expect(d.problems).toHaveLength(1);
    expect(d.problems[0]).toMatchObject({ code: "NO_TRUSTLINE", address: fresh, token: USD });
    expect(d.problems[0]!.message).toContain("no trustline");
  });

  it("is reported once per asset for a deposit", async () => {
    const fresh = acct();
    const r = world({}, true, true, [fresh]);
    const d = await diagnoseAddLiquidity(r as never, POOL, { provider: fresh, lpRecipient: fresh });
    expect(d.problems.filter((p) => p.code === "NO_TRUSTLINE")).toHaveLength(4);
  });

  it("still throws for errors that are not a missing trustline", async () => {
    const bob = acct();
    const r = world({});
    const broken = {
      call: async (c: string, m: string, a?: xdr.ScVal[]) => {
        if (m === "authorized") throw new Error("HostError: Error(Contract, #10)");
        return r.call(c, m, a);
      },
    };
    await expect(
      diagnoseSwap(broken as never, POOL, { sender: bob, recipient: bob, tokenIn: USD }),
    ).rejects.toThrow();
  });
});
