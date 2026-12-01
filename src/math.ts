// Mirrors permitswap-contracts crates/pool/src/math.rs so quotes match what the
// pool will do on chain. test/fixtures/contract-math.json holds cases computed
// by the Rust code, the tests replay all of them.

export const BPS = 10_000n;
export const MIN_LIQUIDITY = 1_000n;
export const MAX_FEE_BPS = 1_000n;

const I128_MAX = (1n << 127n) - 1n;
const U256_MAX = (1n << 256n) - 1n;

export type MathReason = "InvalidAmount" | "InsufficientLiquidity" | "Overflow";

export class MathError extends Error {
  readonly reason: MathReason;
  constructor(reason: MathReason) {
    super(reason);
    this.name = "MathError";
    this.reason = reason;
  }
}

// the contract does these sums in 256 bits and errors past that
function u256(v: bigint): bigint {
  if (v > U256_MAX) throw new MathError("Overflow");
  return v;
}

function i128(v: bigint): bigint {
  if (v > I128_MAX) throw new MathError("Overflow");
  return v;
}

function nonNegative(v: bigint): bigint {
  if (v < 0n) throw new MathError("InvalidAmount");
  return v;
}

export function mulDiv(a: bigint, b: bigint, c: bigint): bigint {
  if (c <= 0n) throw new MathError("InvalidAmount");
  return i128(u256(nonNegative(a) * nonNegative(b)) / c);
}

export function isqrt(n: bigint): bigint {
  if (n < 0n) throw new MathError("InvalidAmount");
  if (n === 0n) return 0n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

/** Output of an exact input swap, the fee is taken from the input side. */
export function getAmountOut(
  amountIn: bigint,
  reserveIn: bigint,
  reserveOut: bigint,
  feeBps: number | bigint,
): bigint {
  if (amountIn <= 0n) throw new MathError("InvalidAmount");
  if (reserveIn <= 0n || reserveOut <= 0n) throw new MathError("InsufficientLiquidity");
  const inAfterFee = u256(amountIn * (BPS - BigInt(feeBps)));
  const numerator = u256(inAfterFee * reserveOut);
  const denominator = u256(reserveIn * BPS + inAfterFee);
  return i128(numerator / denominator);
}

/** How far the execution price falls short of the pool's spot price, in basis points. */
export function priceImpactBps(
  amountIn: bigint,
  amountOut: bigint,
  reserveIn: bigint,
  reserveOut: bigint,
): bigint {
  const ideal = amountIn * reserveOut;
  if (ideal <= 0n) throw new MathError("InvalidAmount");
  const actual = amountOut * reserveIn;
  return actual >= ideal ? 0n : ((ideal - actual) * BPS) / ideal;
}

/** The least output worth signing for, given how much slippage the user accepts. */
export function minAmountOut(amountOut: bigint, slippageBps: number): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 10_000) {
    throw new RangeError("slippageBps must be an integer from 0 to 10000");
  }
  return (amountOut * (BPS - BigInt(slippageBps))) / BPS;
}

/** Shares minted by the first deposit. 1,000 more are locked in the pool. */
export function initialShares(amountA: bigint, amountB: bigint): bigint {
  if (amountA <= 0n || amountB <= 0n) throw new MathError("InvalidAmount");
  const root = i128(isqrt(u256(amountA * amountB)));
  if (root <= MIN_LIQUIDITY) throw new MathError("InsufficientLiquidity");
  return root - MIN_LIQUIDITY;
}

/** Shares for a deposit into a pool that already has liquidity, the smaller side wins. */
export function sharesForDeposit(
  amountA: bigint,
  amountB: bigint,
  reserveA: bigint,
  reserveB: bigint,
  totalSupply: bigint,
): bigint {
  if (amountA <= 0n || amountB <= 0n) throw new MathError("InvalidAmount");
  if (reserveA <= 0n || reserveB <= 0n || totalSupply <= 0n) {
    throw new MathError("InsufficientLiquidity");
  }
  const byA = mulDiv(amountA, totalSupply, reserveA);
  const byB = mulDiv(amountB, totalSupply, reserveB);
  return byA < byB ? byA : byB;
}

export function amountsForShares(
  shares: bigint,
  reserveA: bigint,
  reserveB: bigint,
  totalSupply: bigint,
): [bigint, bigint] {
  if (shares <= 0n) throw new MathError("InvalidAmount");
  if (totalSupply <= 0n || shares > totalSupply) {
    throw new MathError("InsufficientLiquidity");
  }
  return [
    mulDiv(shares, reserveA, totalSupply),
    mulDiv(shares, reserveB, totalSupply),
  ];
}

/** What a deposit really takes when the offered amounts don't match the pool ratio. */
export function optimalAmounts(
  desiredA: bigint,
  desiredB: bigint,
  reserveA: bigint,
  reserveB: bigint,
): [bigint, bigint] {
  if (reserveA <= 0n || reserveB <= 0n) throw new MathError("InsufficientLiquidity");
  const bForA = mulDiv(desiredA, reserveB, reserveA);
  if (bForA <= desiredB) return [desiredA, bForA];
  return [mulDiv(desiredB, reserveA, reserveB), desiredB];
}
