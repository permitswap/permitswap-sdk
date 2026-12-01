import { Keypair, StrKey, scValToNative, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { FactoryClient } from "../src/factory.js";

const cid = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const FACTORY = cid();
const A = cid();
const B = cid();
const C = cid();
const HOOK = cid();

// three pools: A/B at two fees, B/C
const POOLS = [cid(), cid(), cid()];
const CONFIGS: Record<string, { token_a: string; token_b: string; fee_bps: number }> = {
  [POOLS[0]!]: { token_a: A, token_b: B, fee_bps: 30 },
  [POOLS[1]!]: { token_a: A, token_b: B, fee_bps: 100 },
  [POOLS[2]!]: { token_a: B, token_b: C, fee_bps: 30 },
};

function setup(created = POOLS[0]!) {
  const reader = {
    async call(contract: string, method: string, args: xdr.ScVal[] = []) {
      if (method === "pools") {
        const [start, limit] = args.map((a) => Number(scValToNative(a)));
        return POOLS.slice(start, (start ?? 0) + (limit ?? 0));
      }
      if (method === "pool_count") return POOLS.length;
      if (method === "get_pool") return POOLS[0];
      if (method === "config") {
        const c = CONFIGS[contract]!;
        return { ...c, lp_token: cid(), hook: HOOK };
      }
      throw new Error(`unexpected read ${method}`);
    },
  };
  const sent: { method: string; args: unknown[] }[] = [];
  const invoker = {
    async invoke(_c: string, method: string, args: xdr.ScVal[] = []) {
      sent.push({ method, args: args.map((a) => scValToNative(a)) });
      return { hash: "tx1", ledger: 9, returnValue: created };
    },
  };
  return { factory: new FactoryClient(FACTORY, reader as never, invoker as never), sent };
}

describe("FactoryClient", () => {
  it("creates a pool and returns its address", async () => {
    const { factory, sent } = setup();
    const res = await factory.createPool({ tokenA: A, tokenB: B, hook: HOOK, feeBps: 30 });
    expect(res).toEqual({ hash: "tx1", pool: POOLS[0] });
    expect(sent[0]).toEqual({ method: "create_pool", args: [A, B, HOOK, 30] });
  });

  it("pages through every pool", async () => {
    const { factory } = setup();
    expect(await factory.count()).toBe(3);
    expect(await factory.all(2)).toEqual(POOLS);
    expect(await factory.all(3)).toEqual(POOLS);
    expect(await factory.list(1, 1)).toEqual([POOLS[1]]);
  });

  it("finds every pool for a pair regardless of order, hook or fee", async () => {
    const { factory } = setup();
    const ab = await factory.poolsFor(B, A);
    expect(ab.map((p) => [p.pool, p.feeBps])).toEqual([
      [POOLS[0], 30],
      [POOLS[1], 100],
    ]);
    expect((await factory.poolsFor(C, B)).map((p) => p.pool)).toEqual([POOLS[2]]);
    expect(await factory.poolsFor(A, C)).toEqual([]);
  });

  it("looks a pool up by its key", async () => {
    const { factory } = setup();
    expect(await factory.find({ tokenA: A, tokenB: B, hook: HOOK, feeBps: 30 })).toBe(POOLS[0]);
  });
});
