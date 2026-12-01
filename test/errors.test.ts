import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import {
  ERROR_CODES,
  candidates,
  classifyError,
  parseContractError,
} from "../src/errors.js";

const id = () => StrKey.encodeContract(Keypair.random().rawPublicKey());

const simulation = (contractId: string, code: number) =>
  `HostError: Error(Contract, #${code})\n\nEvent log (newest first):\n` +
  `   0: [Diagnostic Event] topics:[error, Error(Contract, #${code})], data:"escalating error to panic"\n` +
  `   1: [Diagnostic Event] contract:${contractId}, topics:[error, Error(Contract, #${code})], data:"x"\n`;

describe("parseContractError", () => {
  it("finds the code and the failing contract", () => {
    const c = id();
    expect(parseContractError(simulation(c, 2))).toEqual({ code: 2, contractId: c });
  });

  it("works on Error objects and on messages without diagnostics", () => {
    expect(parseContractError(new Error("Error(Contract, #7)"))).toEqual({ code: 7 });
    expect(parseContractError({ error: "HostError: Error(Contract, #9)" })).toEqual({
      code: 9,
    });
  });

  it("ignores anything that is not a contract error", () => {
    expect(parseContractError("Error(WasmVm, InvalidAction)")).toBeUndefined();
    expect(parseContractError(undefined)).toBeUndefined();
    expect(classifyError("boom")).toBeUndefined();
  });
});

// the rpc hands symbols back as XdrString objects, which are not plain strings
const sym = (s: string) => ({ toString: () => s });

// same shape the testnet rpc returned for a failed simulation, trimmed
const errorEvent = (contractId: string | null, code: number) => ({
  toXdrObject: () => ({
    inSuccessfulContractCall: false,
    event: {
      contractId: contractId ? StrKey.decodeContract(contractId) : null,
      type: 2,
      body: { v: 0, v0: { topics: [{ sym: sym("error") }, { error: { contractCode: code } }] } },
    },
  }),
});
const callEvent = () => ({
  toXdrObject: () => ({
    event: { contractId: null, type: 2, body: { v: 0, v0: { topics: [{ sym: sym("fn_call") }] } } },
  }),
});

describe("simulation events", () => {
  it("names the contract that raised the error", () => {
    const hook = id();
    const sim = {
      error: "HostError: Error(Contract, #2)",
      events: [callEvent(), errorEvent(hook, 2)],
    };
    expect(parseContractError(sim)).toEqual({ code: 2, contractId: hook });
    expect(classifyError(sim, { hook })?.contract).toBe("hook");
  });

  it("takes the origin when callers re-raise the same error", () => {
    const hook = id();
    const pool = id();
    const sim = {
      error: "HostError: Error(Contract, #2)",
      events: [errorEvent(hook, 2), errorEvent(pool, 2)],
    };
    expect(parseContractError(sim)?.contractId).toBe(hook);
  });

  it("falls back to the message when there are no usable events", () => {
    const sim = { error: "HostError: Error(Contract, #8)", events: [callEvent()] };
    expect(parseContractError(sim)).toEqual({ code: 8 });
  });
});

describe("classifyError", () => {
  it("resolves a shared code to the contract that raised it", () => {
    const pool = id();
    const hook = id();
    const known = { pool, hook };

    const fromHook = classifyError(simulation(hook, 2), known);
    expect(fromHook?.contract).toBe("hook");
    expect(fromHook?.name).toBe("RecipientNotAuthorized");
    expect(fromHook?.message).toContain("recipient");

    const fromPool = classifyError(simulation(pool, 2), known);
    expect(fromPool?.contract).toBe("pool");
    expect(fromPool?.name).toBe("NotInitialized");
  });

  it("does not label an error that another contract raised", () => {
    const hook = id();
    const assetContract = id();
    const sim = {
      error: "HostError: Error(Contract, #3)",
      events: [errorEvent(assetContract, 3)],
    };
    // #3 is SameToken on the pool, but this came from the asset contract
    expect(classifyError(sim, { hook })).toBeUndefined();
    // with nothing known the reading stays ambiguous instead
    expect(classifyError(sim)?.contract).toBeUndefined();
  });

  it("keeps every reading when the source is unknown", () => {
    const err = classifyError("Error(Contract, #1)");
    expect(err?.contract).toBeUndefined();
    expect(err?.candidates.map((c) => c.contract)).toEqual([
      "pool",
      "hook",
      "factory",
      "lpToken",
    ]);
  });

  it("reports unknown codes instead of guessing", () => {
    const err = classifyError("Error(Contract, #99)");
    expect(err?.name).toBe("Unknown");
    expect(err?.code).toBe(99);
  });
});

describe("tables", () => {
  it("lists readings per code", () => {
    expect(candidates(4).map((c) => c.name)).toEqual([
      "InvalidFee",
      "InvalidFee",
      "PoolExists",
      "InsufficientBalance",
    ]);
    expect(Object.keys(ERROR_CODES.pool)).toHaveLength(12);
  });
});
