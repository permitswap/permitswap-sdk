import { getAmountOut, minAmountOut } from "./math.js";
import { diagnoseSwap } from "./authorization.js";
import { PoolClient } from "./pool.js";
import type { Calls } from "./reader.js";
import type { Invoker } from "./tx.js";
import { poolConfig, poolReserves } from "./views.js";

/** A pool's state at one moment, enough to price a swap through it. */
export interface PoolSnapshot {
  pool: string;
  tokenA: string;
  tokenB: string;
  reserveA: bigint;
  reserveB: bigint;
  feeBps: number;
}

export interface Hop {
  pool: string;
  tokenIn: string;
  tokenOut: string;
  amountIn: bigint;
  amountOut: bigint;
  feeBps: number;
}

export interface Route {
  hops: Hop[];
  amountIn: bigint;
  amountOut: bigint;
  /** how far the whole route's price falls short of the spot prices, in basis points */
  priceImpactBps: bigint;
}

/**
 * Decides whether a hop may be used. `first` and `last` say where the hop sits
 * in the route, only the first hop is paid by the original sender and only the
 * last pays the final recipient.
 */
export type HopFilter = (
  snap: PoolSnapshot,
  tokenIn: string,
  tokenOut: string,
  position: { first: boolean; last: boolean },
) => boolean | Promise<boolean>;

function reservesFor(s: PoolSnapshot, tokenIn: string): [bigint, bigint] {
  return tokenIn === s.tokenA ? [s.reserveA, s.reserveB] : [s.reserveB, s.reserveA];
}

function hasPair(s: PoolSnapshot, x: string, y: string): boolean {
  return (s.tokenA === x && s.tokenB === y) || (s.tokenA === y && s.tokenB === x);
}

function trade(s: PoolSnapshot, tokenIn: string, tokenOut: string, amountIn: bigint): Hop | undefined {
  const [rin, rout] = reservesFor(s, tokenIn);
  try {
    const amountOut = getAmountOut(amountIn, rin, rout, s.feeBps);
    if (amountOut <= 0n) return undefined;
    return { pool: s.pool, tokenIn, tokenOut, amountIn, amountOut, feeBps: s.feeBps };
  } catch {
    // an empty or lopsided pool simply isn't a candidate
    return undefined;
  }
}

function impact(hops: Hop[], snaps: Map<string, PoolSnapshot>): bigint {
  let num = hops[0]!.amountIn;
  let den = 1n;
  for (const h of hops) {
    const [rin, rout] = reservesFor(snaps.get(h.pool)!, h.tokenIn);
    num *= rout;
    den *= rin;
  }
  const actual = hops[hops.length - 1]!.amountOut * den;
  return actual >= num ? 0n : ((num - actual) * 10_000n) / num;
}

/**
 * Picks the route that pays out the most. Looks at every pool for the pair, and
 * at two-hop routes through any shared token, so a pair with no direct pool
 * can still trade. Ties go to the shorter route.
 */
export async function bestRoute(
  snapshots: PoolSnapshot[],
  tokenIn: string,
  tokenOut: string,
  amountIn: bigint,
  options: { maxHops?: 1 | 2; filter?: HopFilter } = {},
): Promise<Route | undefined> {
  if (tokenIn === tokenOut) throw new Error("tokenIn and tokenOut are the same token");
  const maxHops = options.maxHops ?? 2;
  const allowed: HopFilter = options.filter ?? (() => true);
  const byPool = new Map(snapshots.map((s) => [s.pool, s]));
  const candidates: Hop[][] = [];

  for (const s of snapshots) {
    if (!hasPair(s, tokenIn, tokenOut)) continue;
    if (!(await allowed(s, tokenIn, tokenOut, { first: true, last: true }))) continue;
    const hop = trade(s, tokenIn, tokenOut, amountIn);
    if (hop) candidates.push([hop]);
  }

  if (maxHops === 2) {
    const mids = new Set<string>();
    for (const s of snapshots) {
      for (const t of [s.tokenA, s.tokenB]) if (t !== tokenIn && t !== tokenOut) mids.add(t);
    }
    for (const mid of mids) {
      for (const first of snapshots) {
        if (!hasPair(first, tokenIn, mid)) continue;
        if (!(await allowed(first, tokenIn, mid, { first: true, last: false }))) continue;
        const h1 = trade(first, tokenIn, mid, amountIn);
        if (!h1) continue;
        for (const second of snapshots) {
          if (second.pool === first.pool || !hasPair(second, mid, tokenOut)) continue;
          if (!(await allowed(second, mid, tokenOut, { first: false, last: true }))) continue;
          const h2 = trade(second, mid, tokenOut, h1.amountOut);
          if (h2) candidates.push([h1, h2]);
        }
      }
    }
  }

  let best: Hop[] | undefined;
  for (const c of candidates) {
    const out = c[c.length - 1]!.amountOut;
    const bestOut = best?.[best.length - 1]?.amountOut ?? -1n;
    if (out > bestOut || (out === bestOut && best && c.length < best.length)) best = c;
  }
  if (!best) return undefined;
  return {
    hops: best,
    amountIn,
    amountOut: best[best.length - 1]!.amountOut,
    priceImpactBps: impact(best, byPool),
  };
}

export async function loadSnapshots(r: Calls, pools: string[]): Promise<PoolSnapshot[]> {
  return Promise.all(
    pools.map(async (pool) => {
      const cfg = await poolConfig(r, pool);
      const [reserveA, reserveB] = await poolReserves(r, pool);
      return {
        pool,
        tokenA: cfg.tokenA,
        tokenB: cfg.tokenB,
        reserveA,
        reserveB,
        feeBps: cfg.feeBps,
      };
    }),
  );
}

export interface QuoteOptions {
  maxHops?: 1 | 2;
  /**
   * Skip pools the swap would be refused by. Give the sender and the final
   * recipient and each candidate hop runs the authorization pre-flight.
   */
  sender?: string;
  recipient?: string;
}

/** Quotes and executes swaps across a set of pools. */
export class Router {
  constructor(
    private readonly reader: Calls,
    private readonly pools: string[],
  ) {}

  async quote(
    tokenIn: string,
    tokenOut: string,
    amountIn: bigint,
    options: QuoteOptions = {},
  ): Promise<Route | undefined> {
    const snaps = await loadSnapshots(this.reader, this.pools);
    const { sender, recipient } = options;
    const filter: HopFilter | undefined =
      sender && recipient
        ? async (snap, tin, _tout, pos) => {
            // between hops the trader holds the middle token, so only the last hop pays the recipient
            const to = pos.last ? recipient : sender;
            const d = await diagnoseSwap(this.reader, snap.pool, { sender, recipient: to, tokenIn: tin });
            return d.ok;
          }
        : undefined;
    return bestRoute(snaps, tokenIn, tokenOut, amountIn, {
      ...(options.maxHops ? { maxHops: options.maxHops } : {}),
      ...(filter ? { filter } : {}),
    });
  }

  /**
   * Runs the route one hop at a time. Soroban allows a single contract call
   * per transaction, so a two-hop route is two transactions and is not
   * atomic: if the second fails you are left holding the middle token.
   */
  async swap(
    invoker: Pick<Invoker, "invoke" | "signer">,
    route: Route,
    options: { slippageBps?: number; recipient?: string } = {},
  ): Promise<{ hashes: string[]; amountOut: bigint }> {
    const slippage = options.slippageBps ?? 50;
    const hashes: string[] = [];
    let received = route.amountIn;
    for (const [i, hop] of route.hops.entries()) {
      const last = i === route.hops.length - 1;
      const client = new PoolClient(hop.pool, this.reader, invoker);
      const res = await client.swap({
        tokenIn: hop.tokenIn,
        amountIn: received,
        minOut: minAmountOut(hop.amountOut, slippage),
        ...(last && options.recipient ? { recipient: options.recipient } : {}),
      });
      hashes.push(res.hash);
      received = res.amountOut;
    }
    return { hashes, amountOut: received };
  }
}
