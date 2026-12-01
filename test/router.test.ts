import { Keypair, StrKey, scValToNative, type xdr } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { getAmountOut, minAmountOut, priceImpactBps } from "../src/math.js";
import { Router, bestRoute, type PoolSnapshot } from "../src/router.js";

const cid = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const A = cid();
const B = cid();
const C = cid();
const me = Keypair.random().publicKey();
const friend = Keypair.random().publicKey();

const snap = (
  tokenA: string,
  tokenB: string,
  reserveA: bigint,
  reserveB: bigint,
  feeBps = 30,
): PoolSnapshot => ({ pool: cid(), tokenA, tokenB, reserveA, reserveB, feeBps });

describe("bestRoute", () => {
  it("takes the deepest pool for the pair", async () => {
    const shallow = snap(A, B, 10_000n, 10_000n);
    const deep = snap(A, B, 100_000n, 100_000n);
    const r = await bestRoute([shallow, deep], A, B, 1_000n);
    expect(r?.hops).toHaveLength(1);
    expect(r?.hops[0]?.pool).toBe(deep.pool);
    expect(r?.amountOut).toBe(getAmountOut(1_000n, 100_000n, 100_000n, 30));
  });

  it("takes the cheaper fee when depth is equal and reads pools in either token order", async () => {
    const dear = snap(A, B, 50_000n, 50_000n, 100);
    const cheap = snap(B, A, 50_000n, 50_000n, 5);
    const r = await bestRoute([dear, cheap], A, B, 1_000n);
    expect(r?.hops[0]?.pool).toBe(cheap.pool);
  });

  it("routes through a middle token when there is no direct pool", async () => {
    const ab = snap(A, B, 10_000n, 10_000n);
    const bc = snap(B, C, 10_000n, 10_000n);
    const r = await bestRoute([ab, bc], A, C, 1_000n);
    expect(r?.hops.map((h) => h.pool)).toEqual([ab.pool, bc.pool]);
    const mid = getAmountOut(1_000n, 10_000n, 10_000n, 30);
    expect(r?.hops[0]?.amountOut).toBe(mid);
    expect(r?.amountOut).toBe(getAmountOut(mid, 10_000n, 10_000n, 30));
    expect(r?.priceImpactBps).toBeGreaterThan(0n);
  });

  it("prefers two deep hops over a thin direct pool", async () => {
    const thin = snap(A, C, 500n, 500n);
    const ab = snap(A, B, 1_000_000n, 1_000_000n);
    const bc = snap(B, C, 1_000_000n, 1_000_000n);
    const r = await bestRoute([thin, ab, bc], A, C, 1_000n);
    expect(r?.hops).toHaveLength(2);
    expect(await bestRoute([thin, ab, bc], A, C, 1_000n, { maxHops: 1 })).toMatchObject({
      hops: [{ pool: thin.pool }],
    });
  });

  it("matches the single pool price impact", async () => {
    const p = snap(A, B, 10_000n, 10_000n);
    const r = await bestRoute([p], A, B, 1_000n);
    expect(r?.priceImpactBps).toBe(priceImpactBps(1_000n, r!.amountOut, 10_000n, 10_000n));
  });

  it("skips pools the filter refuses", async () => {
    const shallow = snap(A, B, 10_000n, 10_000n);
    const deep = snap(A, B, 100_000n, 100_000n);
    const r = await bestRoute([shallow, deep], A, B, 1_000n, {
      filter: (s) => s.pool !== deep.pool,
    });
    expect(r?.hops[0]?.pool).toBe(shallow.pool);
  });

  it("returns nothing when there is no way through, and rejects a same-token ask", async () => {
    expect(await bestRoute([snap(A, B, 1n, 1n)], A, C, 10n)).toBeUndefined();
    expect(await bestRoute([snap(A, B, 0n, 0n)], A, B, 10n)).toBeUndefined();
    await expect(bestRoute([], A, A, 1n)).rejects.toThrow("same token");
  });
});

// a reader over a small set of pools, with a hook that can keep one pool uncleared
function world(pools: Record<string, { a: string; b: string; ra: bigint; rb: bigint }>, uncleared = "") {
  return {
    async call(contract: string, method: string, args: xdr.ScVal[] = []) {
      const p = pools[contract];
      if (method === "config" && p) {
        return { token_a: p.a, token_b: p.b, lp_token: cid(), hook: "HOOKID", fee_bps: 30 };
      }
      if (method === "reserves" && p) return [p.ra, p.rb];
      if (method === "authorized") return true;
      if (method === "pool_cleared") return String(scValToNative(args[0]!)) !== uncleared;
      throw new Error(`unexpected read ${method} on ${contract}`);
    },
  };
}

describe("Router", () => {
  const P1 = cid();
  const P2 = cid();
  const P3 = cid();
  const reader = (uncleared = "") =>
    world(
      {
        [P1]: { a: A, b: B, ra: 10_000n, rb: 10_000n },
        [P2]: { a: A, b: B, ra: 100_000n, rb: 100_000n },
        [P3]: { a: B, b: C, ra: 10_000n, rb: 10_000n },
      },
      uncleared,
    );

  it("quotes across the pools it was given", async () => {
    const router = new Router(reader() as never, [P1, P2, P3]);
    const r = await router.quote(A, B, 1_000n);
    expect(r?.hops[0]?.pool).toBe(P2);
  });

  it("leaves out a pool that is still waiting for its issuer when asked to check", async () => {
    const router = new Router(reader(P2) as never, [P1, P2, P3]);
    expect((await router.quote(A, B, 1_000n, { sender: me, recipient: me }))?.hops[0]?.pool).toBe(P1);
    // without the pre-flight the unusable pool still wins on depth
    expect((await router.quote(A, B, 1_000n))?.hops[0]?.pool).toBe(P2);
  });

  it("runs a two-hop route one transaction per hop and chains the amounts", async () => {
    const router = new Router(reader() as never, [P1, P3]);
    const route = await router.quote(A, C, 1_000n);
    expect(route?.hops).toHaveLength(2);

    const sent: { contract: string; args: unknown[] }[] = [];
    const outs = [route!.hops[0]!.amountOut, route!.hops[1]!.amountOut];
    const invoker = {
      signer: { publicKey: me, sign: async (t: never) => t },
      async invoke(contract: string, _m: string, args: xdr.ScVal[] = []) {
        sent.push({ contract, args: args.map((a) => scValToNative(a)) });
        return { hash: `h${sent.length}`, ledger: 1, returnValue: outs[sent.length - 1] };
      },
    };
    const res = await router.swap(invoker as never, route!, { recipient: friend });

    expect(res.hashes).toEqual(["h1", "h2"]);
    expect(res.amountOut).toBe(outs[1]);
    expect(sent[0]?.contract).toBe(P1);
    expect(sent[0]?.args).toEqual([me, me, A, 1_000n, minAmountOut(outs[0]!, 50)]);
    // the second hop is paid whatever the first returned and goes to the final recipient
    expect(sent[1]?.contract).toBe(P3);
    expect(sent[1]?.args).toEqual([me, friend, B, outs[0], minAmountOut(outs[1]!, 50)]);
  });
});
