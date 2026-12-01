import { Address, Keypair, StrKey, nativeToScVal, xdr, type Transaction } from "@stellar/stellar-sdk";
import { describe, expect, it } from "vitest";
import { PermitswapError } from "../src/errors.js";
import { Reader } from "../src/reader.js";
import {
  getPool,
  listPools,
  lpBalance,
  poolCleared,
  poolConfig,
  poolCount,
  poolReserves,
  quoteSwap,
} from "../src/views.js";

const cid = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const POOL = cid();
const TOKEN_A = cid();
const TOKEN_B = cid();
const LP = cid();
const HOOK = cid();
const FACTORY = cid();

const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const vec = (...v: xdr.ScVal[]) => xdr.ScVal.scvVec(v);

interface Seen {
  contract: string;
  method: string;
  args: xdr.ScVal[];
}

// answers by method name and remembers what it was asked
function fake(answers: Record<string, xdr.ScVal | { error: string; events?: unknown[] }>) {
  const seen: Seen[] = [];
  const server = {
    async simulateTransaction(tx: Transaction) {
      const op = tx.operations[0] as unknown as {
        func: {
          invokeContract: {
            contractAddress: xdr.ScAddress;
            functionName: unknown;
            args: xdr.ScVal[];
          };
        };
      };
      const call = op.func.invokeContract;
      const method = String(call.functionName);
      seen.push({
        contract: Address.fromScAddress(call.contractAddress).toString(),
        method,
        args: call.args,
      });
      const a = answers[method];
      if (a && "error" in a) return { id: "1", latestLedger: 1, events: [], ...a };
      return { id: "1", latestLedger: 1, result: { retval: a, auth: [] } };
    },
  };
  return { reader: new Reader(server as never, "Test SDF Network ; September 2015"), seen };
}

const configValue = () =>
  nativeToScVal({
    token_a: new Address(TOKEN_A),
    token_b: new Address(TOKEN_B),
    lp_token: new Address(LP),
    hook: new Address(HOOK),
    fee_bps: nativeToScVal(30, { type: "u32" }),
  });

describe("Reader", () => {
  it("simulates a call to the right contract and method", async () => {
    const { reader, seen } = fake({ reserves: vec(i128(10_000n), i128(20_000n)) });
    expect(await poolReserves(reader, POOL)).toEqual([10_000n, 20_000n]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.contract).toBe(POOL);
    expect(seen[0]?.method).toBe("reserves");
  });

  it("turns a failed simulation into a typed error that names the hook", async () => {
    const event = (contract: string, code: number) => ({
      toXdrObject: () => ({
        event: {
          contractId: StrKey.decodeContract(contract),
          body: { v0: { topics: [{ sym: { toString: () => "error" } }, { error: { contractCode: code } }] } },
        },
      }),
    });
    const { reader } = fake({
      before_swap: { error: "HostError: Error(Contract, #2)", events: [event(HOOK, 2)] },
    });
    const failing = reader.withKnown({ hook: HOOK, pool: POOL });
    const err = await failing.call(POOL, "before_swap").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PermitswapError);
    expect((err as PermitswapError).contract).toBe("hook");
    expect((err as PermitswapError).name).toBe("RecipientNotAuthorized");
  });

  it("passes plain errors through", async () => {
    const { reader } = fake({ config: { error: "HostError: Error(WasmVm, InvalidAction)" } });
    await expect(poolConfig(reader, POOL)).rejects.toThrow("WasmVm");
  });
});

describe("views", () => {
  it("reads the pool config", async () => {
    const { reader } = fake({ config: configValue() });
    expect(await poolConfig(reader, POOL)).toEqual({
      tokenA: TOKEN_A,
      tokenB: TOKEN_B,
      lpToken: LP,
      hook: HOOK,
      feeBps: 30,
    });
  });

  it("quotes a swap in either direction off the live reserves", async () => {
    const { reader } = fake({
      config: configValue(),
      reserves: vec(i128(10_000n), i128(10_000n)),
    });
    const q = await quoteSwap(reader, POOL, TOKEN_A, 1_000n);
    expect(q.amountOut).toBe(906n);
    expect(q.priceImpactBps).toBe(940n);
    expect(q.tokenOut).toBe(TOKEN_B);
    expect((await quoteSwap(reader, POOL, TOKEN_B, 1_000n)).tokenOut).toBe(TOKEN_A);
    await expect(quoteSwap(reader, POOL, cid(), 1n)).rejects.toThrow("not in this pool");
  });

  it("quotes against uneven reserves", async () => {
    const { reader } = fake({
      config: configValue(),
      reserves: vec(i128(8_000n), i128(10_000n)),
    });
    // paying B for A: 1000 in, 10000 reserve in, 8000 reserve out
    expect((await quoteSwap(reader, POOL, TOKEN_B, 1_000n)).amountOut).toBe(725n);
  });

  it("reads balances, the cleared flag and the factory registry", async () => {
    const owner = Keypair.random().publicKey();
    const { reader, seen } = fake({
      balance: i128(9_000n),
      pool_cleared: xdr.ScVal.scvBool(true),
      get_pool: xdr.ScVal.scvVoid(),
      pool_count: nativeToScVal(2, { type: "u32" }),
      pools: vec(new Address(POOL).toScVal(), new Address(LP).toScVal()),
    });
    expect(await lpBalance(reader, LP, owner)).toBe(9_000n);
    expect(await poolCleared(reader, HOOK, POOL)).toBe(true);
    expect(await getPool(reader, FACTORY, TOKEN_A, TOKEN_B, HOOK, 30)).toBeUndefined();
    expect(await poolCount(reader, FACTORY)).toBe(2);
    expect(await listPools(reader, FACTORY, 0, 10)).toEqual([POOL, LP]);
    expect(seen.find((s) => s.method === "get_pool")?.args).toHaveLength(4);
  });
});
