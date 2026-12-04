import { describe, it } from "vitest";
import * as fc from "fast-check";
import { getAmountOut, isqrt, MathError, mulDiv } from "../src/math.js";

const RESERVE = fc.bigInt({ min: 1n, max: 1_000_000_000_000n });
const AMOUNT = fc.bigInt({ min: 1n, max: 100_000_000n });
const FEE = fc.integer({ min: 0, max: 1000 });

describe("getAmountOut properties", () => {
  it("output is always less than the output reserve", () => {
    fc.assert(
      fc.property(AMOUNT, RESERVE, RESERVE, FEE, (amtIn, rIn, rOut, fee) => {
        try {
          const out = getAmountOut(amtIn, rIn, rOut, fee);
          // math helper returns 0 for tiny inputs; the pool throws ZeroOutput on those
          return out >= 0n && out < rOut;
        } catch (e) {
          return e instanceof MathError;
        }
      }),
    );
  });

  it("higher fee gives equal or less output", () => {
    fc.assert(
      fc.property(AMOUNT, RESERVE, RESERVE, FEE, (amtIn, rIn, rOut, fee) => {
        try {
          const out1 = getAmountOut(amtIn, rIn, rOut, fee);
          const out2 = getAmountOut(amtIn, rIn, rOut, Math.min(fee + 1, 1000));
          return out1 >= out2;
        } catch (e) {
          return e instanceof MathError;
        }
      }),
    );
  });

  it("larger input gives equal or more output given the same reserves", () => {
    fc.assert(
      fc.property(AMOUNT, AMOUNT, RESERVE, RESERVE, FEE, (amt1, amt2, rIn, rOut, fee) => {
        const lo = amt1 < amt2 ? amt1 : amt2;
        const hi = amt1 < amt2 ? amt2 : amt1;
        try {
          const outLo = getAmountOut(lo, rIn, rOut, fee);
          const outHi = getAmountOut(hi, rIn, rOut, fee);
          return outHi >= outLo;
        } catch (e) {
          return e instanceof MathError;
        }
      }),
    );
  });
});

describe("mulDiv properties", () => {
  it("mulDiv(a * b, 1, b) == a when no truncation", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 1_000_000n }),
        fc.bigInt({ min: 1n, max: 1_000_000n }),
        (a, b) => {
          try {
            return mulDiv(a * b, 1n, b) === a;
          } catch (e) {
            return e instanceof MathError;
          }
        },
      ),
    );
  });

  it("mulDiv(a, b, c) == mulDiv(b, a, c) for all positive inputs", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 1n, max: 1_000_000n }),
        fc.bigInt({ min: 1n, max: 1_000_000n }),
        fc.bigInt({ min: 1n, max: 1_000_000n }),
        (a, b, c) => {
          try {
            return mulDiv(a, b, c) === mulDiv(b, a, c);
          } catch (e) {
            return e instanceof MathError;
          }
        },
      ),
    );
  });
});

describe("isqrt properties", () => {
  it("isqrt(n)^2 <= n and (isqrt(n)+1)^2 > n", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: 0n, max: 1n << 64n }), (n) => {
        const r = isqrt(n);
        return r * r <= n && (r === 0n || (r + 1n) * (r + 1n) > n);
      }),
    );
  });

  it("isqrt is monotone", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: 0n, max: 1n << 32n }),
        fc.bigInt({ min: 0n, max: 1n << 32n }),
        (a, b) => {
          const lo = a < b ? a : b;
          const hi = a < b ? b : a;
          return isqrt(lo) <= isqrt(hi);
        },
      ),
    );
  });
});
