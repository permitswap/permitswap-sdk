import { Address, nativeToScVal } from "@stellar/stellar-sdk";
import {
  amountsForShares,
  getAmountOut,
  initialShares,
  optimalAmounts,
  priceImpactBps,
  sharesForDeposit,
} from "./math.js";
import type { Calls } from "./reader.js";

export interface PoolConfig {
  tokenA: string;
  tokenB: string;
  lpToken: string;
  hook: string;
  feeBps: number;
}

export interface SwapQuote {
  amountIn: bigint;
  amountOut: bigint;
  feeBps: number;
  priceImpactBps: bigint;
  tokenIn: string;
  tokenOut: string;
}

const addr = (a: string) => new Address(a).toScVal();
const u32 = (n: number) => nativeToScVal(n, { type: "u32" });

function bigint(v: unknown, what: string): bigint {
  if (typeof v !== "bigint") throw new Error(`${what} did not come back as a number`);
  return v;
}

export async function poolConfig(r: Calls, pool: string): Promise<PoolConfig> {
  const c = (await r.call(pool, "config")) as Record<string, unknown>;
  return {
    tokenA: String(c["token_a"]),
    tokenB: String(c["token_b"]),
    lpToken: String(c["lp_token"]),
    hook: String(c["hook"]),
    feeBps: Number(c["fee_bps"]),
  };
}

/** The pool's live token balances. These are the reserves the pool prices off. */
export async function poolReserves(r: Calls, pool: string): Promise<[bigint, bigint]> {
  const v = (await r.call(pool, "reserves")) as unknown[];
  return [bigint(v[0], "reserve a"), bigint(v[1], "reserve b")];
}

export async function lpSupply(r: Calls, lpToken: string): Promise<bigint> {
  return bigint(await r.call(lpToken, "total_supply"), "total supply");
}

export async function lpBalance(r: Calls, lpToken: string, owner: string): Promise<bigint> {
  return bigint(await r.call(lpToken, "balance", [addr(owner)]), "balance");
}

/** False while a new pool is still waiting for the issuer to authorize it. */
export async function poolCleared(r: Calls, hook: string, pool: string): Promise<boolean> {
  return (await r.call(hook, "pool_cleared", [addr(pool)])) === true;
}

/**
 * Quotes an exact-in swap off the pool's live reserves. It assumes the pool's
 * base fee, a hook that overrides the fee per swap can charge something else.
 */
export async function quoteSwap(
  r: Calls,
  pool: string,
  tokenIn: string,
  amountIn: bigint,
): Promise<SwapQuote> {
  const cfg = await poolConfig(r, pool);
  if (tokenIn !== cfg.tokenA && tokenIn !== cfg.tokenB) {
    throw new Error("that token is not in this pool");
  }
  const [ra, rb] = await poolReserves(r, pool);
  const aToB = tokenIn === cfg.tokenA;
  const [reserveIn, reserveOut] = aToB ? [ra, rb] : [rb, ra];
  const amountOut = getAmountOut(amountIn, reserveIn, reserveOut, cfg.feeBps);
  return {
    amountIn,
    amountOut,
    feeBps: cfg.feeBps,
    priceImpactBps: priceImpactBps(amountIn, amountOut, reserveIn, reserveOut),
    tokenIn,
    tokenOut: aToB ? cfg.tokenB : cfg.tokenA,
  };
}

export async function getPool(
  r: Calls,
  factory: string,
  tokenA: string,
  tokenB: string,
  hook: string,
  feeBps: number,
): Promise<string | undefined> {
  const v = await r.call(factory, "get_pool", [addr(tokenA), addr(tokenB), addr(hook), u32(feeBps)]);
  return typeof v === "string" ? v : undefined;
}

export async function poolCount(r: Calls, factory: string): Promise<number> {
  return Number(await r.call(factory, "pool_count"));
}

export async function listPools(
  r: Calls,
  factory: string,
  start = 0,
  limit = 50,
): Promise<string[]> {
  const v = (await r.call(factory, "pools", [u32(start), u32(limit)])) as unknown[];
  return v.map(String);
}

export async function listAllPools(
  r: Calls,
  factory: string,
  pageSize = 50,
): Promise<string[]> {
  const all: string[] = [];
  let start = 0;
  while (true) {
    const page = await listPools(r, factory, start, pageSize);
    if (page.length === 0) break;
    all.push(...page);
    if (page.length < pageSize) break;
    start += page.length;
  }
  return all;
}

export interface AddLiquidityQuote {
  amountA: bigint;
  amountB: bigint;
  shares: bigint;
}

/** What a deposit will really take and mint, given the pool as it is now. */
export async function quoteAddLiquidity(
  r: Calls,
  pool: string,
  desiredA: bigint,
  desiredB: bigint,
): Promise<AddLiquidityQuote> {
  const cfg = await poolConfig(r, pool);
  const supply = await lpSupply(r, cfg.lpToken);
  if (supply === 0n) {
    return { amountA: desiredA, amountB: desiredB, shares: initialShares(desiredA, desiredB) };
  }
  const [ra, rb] = await poolReserves(r, pool);
  const [amountA, amountB] = optimalAmounts(desiredA, desiredB, ra, rb);
  return { amountA, amountB, shares: sharesForDeposit(amountA, amountB, ra, rb, supply) };
}

export interface RemoveLiquidityQuote {
  amountA: bigint;
  amountB: bigint;
}

export async function quoteRemoveLiquidity(
  r: Calls,
  pool: string,
  shares: bigint,
): Promise<RemoveLiquidityQuote> {
  const cfg = await poolConfig(r, pool);
  const [ra, rb] = await poolReserves(r, pool);
  const [amountA, amountB] = amountsForShares(shares, ra, rb, await lpSupply(r, cfg.lpToken));
  return { amountA, amountB };
}

export interface SpotPrice {
  /** Units of tokenB per one unit of tokenA, scaled to 7 decimal places as a string. */
  aToB: string;
  /** Units of tokenA per one unit of tokenB, scaled to 7 decimal places as a string. */
  bToA: string;
  reserveA: bigint;
  reserveB: bigint;
}

/**
 * Returns the pool's current spot price from live reserves.
 * Does not account for fees or price impact.
 * Pass decimalsA/decimalsB (default 7) to get a human-readable ratio.
 */
export async function spotPrice(
  r: Calls,
  pool: string,
  decimalsA = 7,
  decimalsB = 7,
): Promise<SpotPrice> {
  const [ra, rb] = await poolReserves(r, pool);
  const SCALE = 10_000_000n; // 7 decimal places of precision
  const scaleA = BigInt(10 ** decimalsA);
  const scaleB = BigInt(10 ** decimalsB);
  const aToB = ra > 0n ? ((rb * scaleA * SCALE) / (ra * scaleB)).toString() : "0";
  const bToA = rb > 0n ? ((ra * scaleB * SCALE) / (rb * scaleA)).toString() : "0";
  return { aToB, bToA, reserveA: ra, reserveB: rb };
}
