import { Address, nativeToScVal, type xdr } from "@stellar/stellar-sdk";
import { minAmountOut } from "./math.js";
import type { Calls } from "./reader.js";
import type { Invoker } from "./tx.js";
import { poolConfig, quoteAddLiquidity, quoteRemoveLiquidity, quoteSwap } from "./views.js";

const DEFAULT_SLIPPAGE_BPS = 50;

const addr = (a: string) => new Address(a).toScVal();
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });

// the contract's Amounts struct, keys sorted the way contracttype structs are
const amounts = (a: bigint, b: bigint): xdr.ScVal =>
  nativeToScVal(
    { a, b },
    { type: { a: ["symbol", "i128"], b: ["symbol", "i128"] } },
  );

export interface SwapParams {
  tokenIn: string;
  amountIn: bigint;
  /** who receives the output, defaults to the signer */
  recipient?: string;
  /** how much the price may move against you, in basis points, default 50 */
  slippageBps?: number;
  /** overrides the slippage setting with an exact floor */
  minOut?: bigint;
}

export interface AddLiquidityParams {
  amountA: bigint;
  amountB: bigint;
  /** who receives the LP shares, defaults to the signer */
  lpRecipient?: string;
  slippageBps?: number;
}

export interface RemoveLiquidityParams {
  shares: bigint;
  /** who receives the tokens, defaults to the signer */
  recipient?: string;
  slippageBps?: number;
}

/** Trades and liquidity for one pool. Quotes are taken fresh before every call. */
export class PoolClient {
  constructor(
    readonly poolId: string,
    private readonly reader: Calls,
    private readonly invoker: Pick<Invoker, "invoke" | "signer">,
  ) {}

  private get me(): string {
    return this.invoker.signer.publicKey;
  }

  /** Returns the amount received. */
  async swap(p: SwapParams): Promise<{ hash: string; amountOut: bigint }> {
    const quote = await quoteSwap(this.reader, this.poolId, p.tokenIn, p.amountIn);
    const minOut = p.minOut ?? minAmountOut(quote.amountOut, p.slippageBps ?? DEFAULT_SLIPPAGE_BPS);
    const res = await this.invoker.invoke(this.poolId, "swap", [
      addr(this.me),
      addr(p.recipient ?? this.me),
      addr(p.tokenIn),
      i128(p.amountIn),
      i128(minOut),
    ]);
    return { hash: res.hash, amountOut: res.returnValue as bigint };
  }

  /** Returns the shares minted. */
  async addLiquidity(p: AddLiquidityParams): Promise<{ hash: string; shares: bigint }> {
    const q = await quoteAddLiquidity(this.reader, this.poolId, p.amountA, p.amountB);
    const slip = p.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
    const res = await this.invoker.invoke(this.poolId, "add_liquidity", [
      addr(this.me),
      addr(p.lpRecipient ?? this.me),
      amounts(p.amountA, p.amountB),
      amounts(minAmountOut(q.amountA, slip), minAmountOut(q.amountB, slip)),
    ]);
    return { hash: res.hash, shares: res.returnValue as bigint };
  }

  /** Returns what was paid out of each side. */
  async removeLiquidity(
    p: RemoveLiquidityParams,
  ): Promise<{ hash: string; amountA: bigint; amountB: bigint }> {
    const q = await quoteRemoveLiquidity(this.reader, this.poolId, p.shares);
    const slip = p.slippageBps ?? DEFAULT_SLIPPAGE_BPS;
    const res = await this.invoker.invoke(this.poolId, "remove_liquidity", [
      addr(this.me),
      addr(p.recipient ?? this.me),
      i128(p.shares),
      amounts(minAmountOut(q.amountA, slip), minAmountOut(q.amountB, slip)),
    ]);
    const out = res.returnValue as { a: bigint; b: bigint };
    return { hash: res.hash, amountA: out.a, amountB: out.b };
  }

  /** Transfers LP shares from the signer to `to`. */
  async transferLpShares(
    to: string,
    shares: bigint,
  ): Promise<{ hash: string }> {
    const cfg = await this.config();
    const res = await this.invoker.invoke(cfg.lpToken, "transfer", [
      addr(this.me),
      addr(to),
      i128(shares),
    ]);
    return { hash: res.hash };
  }

  config() {
    return poolConfig(this.reader, this.poolId);
  }
}
