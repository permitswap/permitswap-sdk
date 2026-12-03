import { Address } from "@stellar/stellar-sdk";
import { PermitswapError, parseContractError } from "./errors.js";
import type { Calls } from "./reader.js";
import { poolCleared, poolConfig } from "./views.js";

export type ProblemCode =
  | "UNKNOWN_TOKEN"
  | "SENDER_NOT_AUTHORIZED"
  | "RECIPIENT_NOT_AUTHORIZED"
  | "NO_TRUSTLINE"
  | "POOL_NOT_CLEARED";

export interface Problem {
  code: ProblemCode;
  /** the address that fails the check */
  address: string;
  /** the asset whose issuer has not authorized it */
  token?: string;
  message: string;
}

export interface Diagnosis {
  ok: boolean;
  problems: Problem[];
}

/** Whether the asset issuer has authorized this address, read from the Stellar Asset Contract. */
export async function isAuthorized(r: Calls, token: string, who: string): Promise<boolean> {
  return (await r.call(token, "authorized", [new Address(who).toScVal()])) === true;
}

// the asset contract reverts with this for a classic account that has no trustline to the asset
const TRUSTLINE_MISSING = 13;

function missingTrustline(e: unknown): boolean {
  const code = e instanceof PermitswapError ? e.code : parseContractError(e)?.code;
  return code === TRUSTLINE_MISSING;
}

async function pending(r: Calls, hook: string, pool: string): Promise<Problem[]> {
  let cleared: boolean;
  try {
    cleared = await poolCleared(r, hook, pool);
  } catch {
    // a hook that does not expose pool_cleared has nothing to say here
    return [];
  }
  return cleared
    ? []
    : [
        {
          code: "POOL_NOT_CLEARED",
          address: pool,
          message: "The issuer has not authorized this pool yet, so it cannot hold the asset.",
        },
      ];
}

function finish(problems: Problem[]): Diagnosis {
  return { ok: problems.length === 0, problems };
}

async function check(
  r: Calls,
  tokens: string[],
  who: string,
  code: ProblemCode,
  role: string,
): Promise<Problem[]> {
  const out: Problem[] = [];
  for (const token of tokens) {
    let authorized: boolean;
    try {
      authorized = await isAuthorized(r, token, who);
    } catch (e) {
      if (!missingTrustline(e)) throw e;
      out.push({
        code: "NO_TRUSTLINE",
        address: who,
        token,
        message: `The ${role} has no trustline for ${token}, so it cannot hold the asset.`,
      });
      continue;
    }
    if (!authorized) {
      out.push({
        code,
        address: who,
        token,
        message: `The ${role} is not authorized by the issuer of ${token}.`,
      });
    }
  }
  return out;
}

/**
 * Pre-flight for a swap, so a UI can say why it would fail before anyone signs.
 * This mirrors the sac-auth hook, the trader must be authorized for what they
 * pay with and the recipient for what they receive. The chain has the last word.
 */
export async function diagnoseSwap(
  r: Calls,
  pool: string,
  p: { sender: string; recipient: string; tokenIn: string },
): Promise<Diagnosis> {
  const cfg = await poolConfig(r, pool);
  if (p.tokenIn !== cfg.tokenA && p.tokenIn !== cfg.tokenB) {
    return finish([
      {
        code: "UNKNOWN_TOKEN",
        address: p.sender,
        token: p.tokenIn,
        message: "That token is not part of this pool.",
      },
    ]);
  }
  const tokenOut = p.tokenIn === cfg.tokenA ? cfg.tokenB : cfg.tokenA;
  return finish([
    ...(await check(r, [p.tokenIn], p.sender, "SENDER_NOT_AUTHORIZED", "sender")),
    ...(await check(r, [tokenOut], p.recipient, "RECIPIENT_NOT_AUTHORIZED", "recipient")),
    ...(await pending(r, cfg.hook, pool)),
  ]);
}

/** Depositing needs both the provider and the share recipient cleared on both assets. */
export async function diagnoseAddLiquidity(
  r: Calls,
  pool: string,
  p: { provider: string; lpRecipient: string },
): Promise<Diagnosis> {
  const cfg = await poolConfig(r, pool);
  const tokens = [cfg.tokenA, cfg.tokenB];
  return finish([
    ...(await check(r, tokens, p.provider, "SENDER_NOT_AUTHORIZED", "provider")),
    ...(await check(r, tokens, p.lpRecipient, "RECIPIENT_NOT_AUTHORIZED", "share recipient")),
    ...(await pending(r, cfg.hook, pool)),
  ]);
}

export async function diagnoseRemoveLiquidity(
  r: Calls,
  pool: string,
  p: { owner: string; recipient: string },
): Promise<Diagnosis> {
  const cfg = await poolConfig(r, pool);
  const tokens = [cfg.tokenA, cfg.tokenB];
  return finish([
    ...(await check(r, tokens, p.owner, "SENDER_NOT_AUTHORIZED", "share owner")),
    ...(await check(r, tokens, p.recipient, "RECIPIENT_NOT_AUTHORIZED", "recipient")),
    ...(await pending(r, cfg.hook, pool)),
  ]);
}

/** Shares are exposure to both assets, so both ends must be cleared on both. */
export async function diagnoseLpTransfer(
  r: Calls,
  pool: string,
  p: { from: string; to: string },
): Promise<Diagnosis> {
  const cfg = await poolConfig(r, pool);
  const tokens = [cfg.tokenA, cfg.tokenB];
  return finish([
    ...(await check(r, tokens, p.from, "SENDER_NOT_AUTHORIZED", "sender")),
    ...(await check(r, tokens, p.to, "RECIPIENT_NOT_AUTHORIZED", "recipient")),
  ]);
}
