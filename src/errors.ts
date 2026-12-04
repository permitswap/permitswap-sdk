import { StrKey } from "@stellar/stellar-sdk";

export type ContractName = "pool" | "hook" | "factory" | "lpToken";

// codes mirror the #[contracterror] enums in permitswap-contracts
export const ERROR_CODES: Record<ContractName, Record<number, string>> = {
  pool: {
    1: "AlreadyInitialized",
    2: "NotInitialized",
    3: "SameToken",
    4: "InvalidFee",
    5: "InvalidAmount",
    6: "InsufficientLiquidity",
    7: "SlippageExceeded",
    8: "UnknownToken",
    9: "ZeroOutput",
    10: "Overflow",
    11: "LockedLiquidity",
    12: "InvariantViolated",
  },
  hook: {
    1: "NotAuthorized",
    2: "RecipientNotAuthorized",
    3: "PoolNotRegistered",
    4: "InvalidFee",
    5: "AlreadyRegistered",
  },
  factory: {
    1: "AlreadyInitialized",
    2: "NotInitialized",
    3: "SameToken",
    4: "PoolExists",
  },
  lpToken: {
    1: "AlreadyInitialized",
    2: "NotInitialized",
    3: "InvalidAmount",
    4: "InsufficientBalance",
    5: "InsufficientAllowance",
    6: "BadExpiration",
  },
};

const MESSAGES: Record<string, string> = {
  NotAuthorized: "The sender is not authorized by the asset issuer.",
  RecipientNotAuthorized: "The recipient is not authorized by the asset issuer.",
  PoolNotRegistered: "The pool is not registered with its hook.",
  AlreadyRegistered: "This pool is already registered with its hook.",
  InvalidFee: "The fee is above the 10 percent cap.",
  AlreadyInitialized: "This contract is already initialized.",
  NotInitialized: "This contract is not initialized yet.",
  SameToken: "A pool needs two different tokens.",
  InvalidAmount: "The amount must be positive.",
  InsufficientLiquidity: "The pool does not have enough liquidity for this.",
  SlippageExceeded: "The price moved past your slippage limit.",
  UnknownToken: "That token is not part of this pool.",
  ZeroOutput: "The amount is too small to produce any output.",
  Overflow: "The amount is too large.",
  LockedLiquidity: "These shares are locked in the pool and cannot be redeemed.",
  InvariantViolated: "The swap would have lowered the pool invariant.",
  PoolExists: "A pool with this pair, hook and fee already exists.",
  InsufficientBalance: "Not enough LP shares.",
  InsufficientAllowance: "The allowance is too low.",
  BadExpiration: "The allowance expiration is in the past.",
};

export interface ParsedContractError {
  code: number;
  /** the contract that raised it, when the diagnostics say so */
  contractId?: string;
}

const CODE = /Error\(Contract, #(\d+)\)/;
const FAILED_AT = /contract:(C[A-Z2-7]{55}),\s*topics:\[error,\s*Error\(Contract, #\d+\)/;

function text(input: unknown): string {
  if (typeof input === "string") return input;
  if (input instanceof Error) return input.message;
  if (typeof input === "object" && input !== null) {
    const msg = (input as { message?: unknown; error?: unknown }).message ??
      (input as { error?: unknown }).error;
    if (typeof msg === "string") return msg;
  }
  return "";
}

// A failed simulation from the rpc carries diagnostic events. The error event
// names the contract that failed, which the message alone does not. Read off
// stellar-sdk 17 against the public testnet rpc: event.body.v0.topics is
// [error, {contractCode}] with the symbol as an XdrString and event.contractId is the raw 32 bytes.
function fromEvent(e: unknown): ParsedContractError | undefined {
  const wrapped = e as { toXdrObject?: () => unknown } | null;
  const obj = typeof wrapped?.toXdrObject === "function" ? wrapped.toXdrObject() : e;
  const ev = (obj as { event?: Record<string, any> } | null)?.event;
  const topics: any[] | undefined = ev?.["body"]?.v0?.topics;
  // symbols come back as XdrString objects, not plain strings
  if (!Array.isArray(topics) || String(topics[0]?.sym) !== "error") return undefined;
  const code = topics[1]?.error?.contractCode;
  if (typeof code !== "number") return undefined;
  const id = ev?.["contractId"];
  return id
    ? { code, contractId: StrKey.encodeContract(id as Parameters<typeof StrKey.encodeContract>[0]) }
    : { code };
}

/**
 * Pulls the contract error code out of a simulation error or a thrown error.
 * Pass the whole simulation response when you have it, its events say which
 * contract raised the error. The first error event is the origin, later ones
 * are the callers passing it up.
 */
export function parseContractError(input: unknown): ParsedContractError | undefined {
  const events = (input as { events?: unknown } | null)?.events;
  if (Array.isArray(events)) {
    for (const e of events) {
      const hit = fromEvent(e);
      if (hit) return hit;
    }
  }
  const s = text(input);
  const code = CODE.exec(s);
  if (!code?.[1]) return undefined;
  const at = FAILED_AT.exec(s);
  return at?.[1]
    ? { code: Number(code[1]), contractId: at[1] }
    : { code: Number(code[1]) };
}

export interface Candidate {
  contract: ContractName;
  name: string;
}

/**
 * Codes are per contract, so the same number means different things. A swap
 * that the hook rejects surfaces as #1 or #2 and so does a pool error.
 */
export function candidates(code: number): Candidate[] {
  const out: Candidate[] = [];
  for (const contract of Object.keys(ERROR_CODES) as ContractName[]) {
    const name = ERROR_CODES[contract][code];
    if (name) out.push({ contract, name });
  }
  return out;
}

export class PermitswapError extends Error {
  readonly code: number;
  readonly contract: ContractName | undefined;
  readonly candidates: Candidate[];

  constructor(
    code: number,
    name: string,
    contract: ContractName | undefined,
    all: Candidate[],
  ) {
    super(MESSAGES[name] ?? `Contract error #${code}`);
    this.name = name;
    this.code = code;
    this.contract = contract;
    this.candidates = all;
  }
}

export type KnownContracts = Partial<Record<ContractName, string>>;

export class ConfirmationTimeoutError extends Error {
  constructor(
    readonly hash: string,
    readonly attempts: number,
  ) {
    super(`Transaction ${hash} was not confirmed after ${attempts} attempts`);
    this.name = "ConfirmationTimeoutError";
  }
}

/**
 * Turns a failed simulation or transaction into a typed error. If the
 * diagnostics name the failing contract and it is one of `known`, the result
 * is exact. If they name some other contract and `known` is set, the error is
 * not ours and this returns undefined. With no way to tell, the first
 * candidate wins and the rest stay on `candidates` for the caller to inspect.
 */
export function classifyError(
  input: unknown,
  known: KnownContracts = {},
): PermitswapError | undefined {
  const parsed = parseContractError(input);
  if (!parsed) return undefined;
  const all = candidates(parsed.code);

  if (parsed.contractId) {
    for (const contract of Object.keys(known) as ContractName[]) {
      const name = ERROR_CODES[contract][parsed.code];
      if (known[contract] === parsed.contractId && name) {
        return new PermitswapError(parsed.code, name, contract, all);
      }
    }
    // the origin is a contract we were told about but not one of ours, an asset
    // contract refusing a transfer for instance. Its code means something else.
    if (Object.keys(known).length > 0) return undefined;
  }
  const first = all[0];
  return new PermitswapError(
    parsed.code,
    first?.name ?? "Unknown",
    undefined,
    all,
  );
}
