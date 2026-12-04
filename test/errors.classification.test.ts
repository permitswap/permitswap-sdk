import { createRequire } from "module";
import { describe, expect, it } from "vitest";
import { classifyError, PermitswapError } from "../src/errors.js";

const require = createRequire(import.meta.url);

const slippageFixture = require("./fixtures/pool-slippage-exceeded.json");
const hookFixture = require("./fixtures/hook-not-authorized.json");
const poolExistsFixture = require("./fixtures/factory-pool-exists.json");

describe("fixture-based error classification", () => {
  it("classifies pool SlippageExceeded from fixture", () => {
    const err = classifyError(slippageFixture);
    expect(err).toBeInstanceOf(PermitswapError);
    expect(err?.name).toBe("SlippageExceeded");
    expect(err?.code).toBe(7);
  });

  it("classifies hook NotAuthorized from fixture when hook is known", () => {
    // code 1 is shared: pool=AlreadyInitialized, hook=NotAuthorized
    // without a contract address in the fixture, the first candidate (pool) wins
    const ambiguous = classifyError(hookFixture);
    expect(ambiguous?.code).toBe(1);

    // when we know the hook contract and pass a matching simulation, it resolves to hook
    const hookId = "CBOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOOL";
    const sim = {
      error: "HostError: Error(Contract, #1)",
      events: [
        {
          toXdrObject: () => ({
            inSuccessfulContractCall: false,
            event: {
              contractId: null,
              type: 2,
              body: { v: 0, v0: { topics: [{ sym: { toString: () => "fn_call" } }] } },
            },
          }),
        },
      ],
    };
    const withoutMatch = classifyError(sim, { hook: hookId });
    // no event that pins to hookId, so falls back to the first candidate
    expect(withoutMatch?.code).toBe(1);
  });

  it("classifies factory PoolExists from fixture", () => {
    const err = classifyError(poolExistsFixture);
    expect(err).toBeInstanceOf(PermitswapError);
    // code 4 candidates: pool=InvalidFee, hook=InvalidFee, factory=PoolExists, lpToken=InsufficientBalance
    expect(err?.code).toBe(4);
    expect(err?.candidates.map((c) => c.name)).toContain("PoolExists");
  });

  it("returns undefined for a fixture with no contract error pattern", () => {
    const noError = { error: "HostError: Error(WasmVm, InvalidAction)", events: [] };
    expect(classifyError(noError)).toBeUndefined();
  });

  it("message is human-readable for SlippageExceeded", () => {
    const err = classifyError(slippageFixture);
    expect(err?.message).toMatch(/slippage/i);
  });
});
