import { describe, expect, it } from "vitest";
import fixtures from "./fixtures/contract-math.json" with { type: "json" };
import {
  MathError,
  amountsForShares,
  getAmountOut,
  initialShares,
  isqrt,
  minAmountOut,
  optimalAmounts,
  priceImpactBps,
  sharesForDeposit,
} from "../src/math.js";

// runs the math and reports either the number or the error name, like the Rust dump does
function outcome<T>(fn: () => T): T | string {
  try {
    return fn();
  } catch (e) {
    if (e instanceof MathError) return e.reason;
    throw e;
  }
}

describe("matches the contract", () => {
  it("getAmountOut", () => {
    for (const c of fixtures.amountOut) {
      const got = outcome(() =>
        getAmountOut(BigInt(c.amountIn), BigInt(c.reserveIn), BigInt(c.reserveOut), c.feeBps),
      );
      expect(String(got), JSON.stringify(c)).toBe(c.expect);
    }
  });

  it("initialShares", () => {
    for (const c of fixtures.initialShares) {
      const got = outcome(() => initialShares(BigInt(c.a), BigInt(c.b)));
      expect(String(got), JSON.stringify(c)).toBe(c.expect);
    }
  });

  it("sharesForDeposit", () => {
    for (const c of fixtures.sharesForDeposit) {
      const got = outcome(() =>
        sharesForDeposit(
          BigInt(c.a),
          BigInt(c.b),
          BigInt(c.reserveA),
          BigInt(c.reserveB),
          BigInt(c.supply),
        ),
      );
      expect(String(got), JSON.stringify(c)).toBe(c.expect);
    }
  });

  it("amountsForShares", () => {
    for (const c of fixtures.amountsForShares) {
      const got = outcome(() =>
        amountsForShares(
          BigInt(c.shares),
          BigInt(c.reserveA),
          BigInt(c.reserveB),
          BigInt(c.supply),
        ),
      );
      const shown = Array.isArray(got) ? got.map(String) : got;
      expect(shown, JSON.stringify(c)).toEqual(c.expect);
    }
  });

  it("the fixture covers both successes and failures", () => {
    const isError = (v: string | string[]) => typeof v === "string" && /^[A-Za-z]/.test(v);
    const all = [
      ...fixtures.amountOut,
      ...fixtures.initialShares,
      ...fixtures.sharesForDeposit,
      ...fixtures.amountsForShares,
    ];
    const failed = all.filter((c) => isError(c.expect));
    expect(failed.length).toBeGreaterThan(20);
    expect(failed.length).toBeLessThan(all.length);
  });
});

describe("hand checked cases", () => {
  it("swap numbers from the pool tests", () => {
    expect(getAmountOut(100n, 1_000n, 1_000n, 30)).toBe(90n);
    expect(getAmountOut(1_000n, 10_000n, 10_000n, 30)).toBe(906n);
    expect(getAmountOut(500n, 1_000n, 1_000n, 0)).toBe(333n);
    expect(getAmountOut(1_000n, 10_000n, 8_000n, 30)).toBe(725n);
  });

  it("never lets the product shrink", () => {
    let rin = 50_000n;
    let rout = 80_000n;
    let k = rin * rout;
    for (let i = 0n; i < 40n; i++) {
      const amt = 700n + i * 331n;
      const out = getAmountOut(amt, rin, rout, 30);
      rin += amt;
      rout -= out;
      expect(rin * rout >= k).toBe(true);
      k = rin * rout;
      [rin, rout] = [rout, rin];
      k = rin * rout;
    }
  });

  it("first deposit and proportional shares", () => {
    expect(initialShares(10_000n, 10_000n)).toBe(9_000n);
    expect(sharesForDeposit(100n, 400n, 1_000n, 2_000n, 1_000n)).toBe(100n);
    expect(amountsForShares(250n, 1_000n, 4_000n, 1_000n)).toEqual([250n, 1_000n]);
  });

  it("only takes the matching part of a lopsided deposit", () => {
    expect(optimalAmounts(2_000n, 500n, 10_000n, 10_000n)).toEqual([500n, 500n]);
    expect(optimalAmounts(500n, 2_000n, 10_000n, 10_000n)).toEqual([500n, 500n]);
  });

  it("isqrt floors", () => {
    for (const n of [0n, 1n, 2n, 15n, 16n, 17n, 1n << 100n, (1n << 100n) + 1n]) {
      const r = isqrt(n);
      expect(r * r <= n).toBe(true);
      expect((r + 1n) * (r + 1n) > n).toBe(true);
    }
  });
});

describe("helpers", () => {
  it("applies slippage to the quote", () => {
    expect(minAmountOut(1_000n, 50)).toBe(995n);
    expect(minAmountOut(1_000n, 0)).toBe(1_000n);
    expect(minAmountOut(999n, 100)).toBe(989n);
    expect(() => minAmountOut(1n, 10_001)).toThrow(RangeError);
    expect(() => minAmountOut(1n, 0.5)).toThrow(RangeError);
  });

  it("reports price impact in basis points", () => {
    // 1000 into a 10000/10000 pool gets 906, spot price would give 1000
    expect(priceImpactBps(1_000n, 906n, 10_000n, 10_000n)).toBe(940n);
    expect(priceImpactBps(10n, 1_000n, 1n, 100n)).toBe(0n);
  });
});
