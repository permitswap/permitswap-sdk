import { Keypair, StrKey, scValToNative, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { PoolClient } from "../src/pool.js";

const cid = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const POOL = cid();
const A = cid();
const B = cid();
const LP = cid();
const HOOK = cid();
const me = Keypair.random().publicKey();
const friend = Keypair.random().publicKey();

function setup(reserves: [bigint, bigint], supply: bigint, returns: unknown = undefined) {
  const reader = {
    async call(_contract: string, method: string) {
      if (method === "config") {
        return { token_a: A, token_b: B, lp_token: LP, hook: HOOK, fee_bps: 30 };
      }
      if (method === "reserves") return reserves;
      if (method === "total_supply") return supply;
      throw new Error(`unexpected read ${method}`);
    },
  };
  const sent: { contract: string; method: string; args: unknown[] }[] = [];
  const invoker = {
    signer: { publicKey: me, sign: async (t: never) => t },
    async invoke(contract: string, method: string, args: xdr.ScVal[] = []) {
      sent.push({ contract, method, args: args.map((a) => scValToNative(a)) });
      return { hash: "h1", ledger: 5, returnValue: returns };
    },
  };
  return { pool: new PoolClient(POOL, reader as never, invoker as never), sent };
}

describe("swap", () => {
  it("quotes, applies slippage and defaults the recipient to the signer", async () => {
    const { pool, sent } = setup([10_000n, 10_000n], 10_000n, 906n);
    const res = await pool.swap({ tokenIn: A, amountIn: 1_000n });
    expect(res).toEqual({ hash: "h1", amountOut: 906n });
    // 906 less 50 bps rounds down to 901
    expect(sent[0]).toEqual({
      contract: POOL,
      method: "swap",
      args: [me, me, A, 1_000n, 901n],
    });
  });

  it("takes an explicit recipient and floor", async () => {
    const { pool, sent } = setup([10_000n, 10_000n], 10_000n, 906n);
    await pool.swap({ tokenIn: B, amountIn: 1_000n, recipient: friend, minOut: 900n });
    expect(sent[0]?.args).toEqual([me, friend, B, 1_000n, 900n]);
  });

  it("refuses a token that is not in the pool before sending anything", async () => {
    const { pool, sent } = setup([10_000n, 10_000n], 10_000n);
    await expect(pool.swap({ tokenIn: cid(), amountIn: 1n })).rejects.toThrow("not in this pool");
    expect(sent).toHaveLength(0);
  });
});

describe("liquidity", () => {
  it("first deposit uses the offered amounts", async () => {
    const { pool, sent } = setup([0n, 0n], 0n, 9_000n);
    const res = await pool.addLiquidity({ amountA: 10_000n, amountB: 10_000n });
    expect(res.shares).toBe(9_000n);
    expect(sent[0]?.method).toBe("add_liquidity");
    expect(sent[0]?.args).toEqual([
      me,
      me,
      { a: 10_000n, b: 10_000n },
      { a: 9_950n, b: 9_950n },
    ]);
  });

  it("sets the floor from what the pool will actually take", async () => {
    const { pool, sent } = setup([10_000n, 10_000n], 10_000n, 500n);
    await pool.addLiquidity({ amountA: 2_000n, amountB: 500n, lpRecipient: friend });
    expect(sent[0]?.args).toEqual([
      me,
      friend,
      { a: 2_000n, b: 500n },
      { a: 497n, b: 497n },
    ]);
  });

  it("removes liquidity and reports what came out", async () => {
    const { pool, sent } = setup([10_000n, 20_000n], 10_000n, { a: 4_500n, b: 9_000n });
    const res = await pool.removeLiquidity({ shares: 4_500n });
    expect(res).toEqual({ hash: "h1", amountA: 4_500n, amountB: 9_000n });
    expect(sent[0]?.args).toEqual([me, me, 4_500n, { a: 4_477n, b: 8_955n }]);
  });

  it("passes a failing call straight up", async () => {
    const reader = {
      async call(_c: string, method: string) {
        return method === "config"
          ? { token_a: A, token_b: B, lp_token: LP, hook: HOOK, fee_bps: 30 }
          : method === "reserves"
            ? ([10_000n, 10_000n] as [bigint, bigint])
            : 10_000n;
      },
    };
    const invoker = {
      signer: { publicKey: me, sign: async (t: never) => t },
      async invoke(): Promise<never> {
        throw new Error("refused");
      },
    };
    const pool = new PoolClient(POOL, reader as never, invoker as never);
    await expect(pool.removeLiquidity({ shares: 100n })).rejects.toThrow("refused");
  });
});
