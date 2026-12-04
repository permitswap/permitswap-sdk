import { scValToNative, xdr } from "@stellar/stellar-sdk";

export type PoolEventKind = "Swapped" | "LiquidityAdded" | "LiquidityRemoved";

export interface SwappedEvent {
  kind: "Swapped";
  sender: string;
  recipient: string;
  tokenIn: string;
  amountIn: bigint;
  amountOut: bigint;
  feeBps: number;
}

export interface LiquidityAddedEvent {
  kind: "LiquidityAdded";
  provider: string;
  lpRecipient: string;
  amountA: bigint;
  amountB: bigint;
  shares: bigint;
}

export interface LiquidityRemovedEvent {
  kind: "LiquidityRemoved";
  owner: string;
  recipient: string;
  amountA: bigint;
  amountB: bigint;
  shares: bigint;
}

export type PoolEvent = SwappedEvent | LiquidityAddedEvent | LiquidityRemovedEvent;

function str(v: unknown): string {
  return String(v);
}

function big(v: unknown): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number") return BigInt(v);
  throw new Error(`expected bigint, got ${typeof v}`);
}

/**
 * Decodes a raw Stellar event into a typed PoolEvent.
 * Returns undefined for events that are not pool events (e.g. SAC transfers).
 * Pass events from a successful transaction's result or diagnostic event list.
 */
export function decodePoolEvent(
  raw: xdr.DiagnosticEvent | xdr.ContractEvent,
): PoolEvent | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ev = raw as any;
    // DiagnosticEvent wraps a ContractEvent in .event(); ContractEvent has .body() directly
    const ce = typeof ev.event === "function" ? ev.event() : ev;
    const v0 = ce.body().v0();
    const topics: xdr.ScVal[] = v0.topics();
    if (topics.length < 2) return undefined;

    const topicStrs = topics.map((t: xdr.ScVal) => {
      const native = scValToNative(t);
      return typeof native === "string" ? native : String(native);
    });

    const kind = topicStrs[0];
    const data = scValToNative(v0.data()) as Record<string, unknown>;

    if (kind === "Swapped") {
      return {
        kind: "Swapped",
        sender: str(topicStrs[1]),
        recipient: str(data["recipient"]),
        tokenIn: str(data["token_in"]),
        amountIn: big(data["amount_in"]),
        amountOut: big(data["amount_out"]),
        feeBps: Number(data["fee_bps"]),
      };
    }
    if (kind === "LiquidityAdded") {
      return {
        kind: "LiquidityAdded",
        provider: str(topicStrs[1]),
        lpRecipient: str(data["lp_recipient"]),
        amountA: big(data["amount_a"]),
        amountB: big(data["amount_b"]),
        shares: big(data["shares"]),
      };
    }
    if (kind === "LiquidityRemoved") {
      return {
        kind: "LiquidityRemoved",
        owner: str(topicStrs[1]),
        recipient: str(data["recipient"]),
        amountA: big(data["amount_a"]),
        amountB: big(data["amount_b"]),
        shares: big(data["shares"]),
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}
