import { Address, nativeToScVal } from "@stellar/stellar-sdk";
import { getAmountOut, priceImpactBps } from "./math.js";
import type { Reader } from "./reader.js";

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

export async function poolConfig(r: Reader, pool: string): Promise<PoolConfig> {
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
export async function poolReserves(r: Reader, pool: string): Promise<[bigint, bigint]> {
  const v = (await r.call(pool, "reserves")) as unknown[];
  return [bigint(v[0], "reserve a"), bigint(v[1], "reserve b")];
}

export async function lpSupply(r: Reader, lpToken: string): Promise<bigint> {
  return bigint(await r.call(lpToken, "total_supply"), "total supply");
}

export async function lpBalance(r: Reader, lpToken: string, owner: string): Promise<bigint> {
  return bigint(await r.call(lpToken, "balance", [addr(owner)]), "balance");
}

/** False while a new pool is still waiting for the issuer to authorize it. */
export async function poolCleared(r: Reader, hook: string, pool: string): Promise<boolean> {
  return (await r.call(hook, "pool_cleared", [addr(pool)])) === true;
}

/**
 * Quotes an exact-in swap off the pool's live reserves. It assumes the pool's
 * base fee, a hook that overrides the fee per swap can charge something else.
 */
export async function quoteSwap(
  r: Reader,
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
  r: Reader,
  factory: string,
  tokenA: string,
  tokenB: string,
  hook: string,
  feeBps: number,
): Promise<string | undefined> {
  const v = await r.call(factory, "get_pool", [addr(tokenA), addr(tokenB), addr(hook), u32(feeBps)]);
  return typeof v === "string" ? v : undefined;
}

export async function poolCount(r: Reader, factory: string): Promise<number> {
  return Number(await r.call(factory, "pool_count"));
}

export async function listPools(
  r: Reader,
  factory: string,
  start = 0,
  limit = 50,
): Promise<string[]> {
  const v = (await r.call(factory, "pools", [u32(start), u32(limit)])) as unknown[];
  return v.map(String);
}
