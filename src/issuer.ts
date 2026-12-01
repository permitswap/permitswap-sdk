import { Address, Asset, Operation, nativeToScVal } from "@stellar/stellar-sdk";
import type { Calls } from "./reader.js";
import type { InvokeResult, Invoker } from "./tx.js";

// account flag bits from the stellar protocol
export const AUTH_REQUIRED = 1;
export const AUTH_REVOCABLE = 2;
export const AUTH_CLAWBACK_ENABLED = 8;

type Issuer = Pick<Invoker, "invoke" | "submit" | "deployAssetContract" | "signer">;

/** The Stellar Asset Contract id for a classic asset on this network. */
export function assetContractId(asset: Asset, passphrase: string): string {
  return asset.contractId(passphrase);
}

/**
 * Turns the signer's account into a regulated issuer: holders need the issuer's
 * authorization, it can revoke it, and it can claw balances back. These flags
 * apply to trustlines made after they are set, so set them before anyone
 * holds the asset. Clawback requires revocable.
 */
export function setUpRegulatedIssuer(issuer: Pick<Invoker, "submit">): Promise<InvokeResult> {
  return issuer.submit(
    Operation.setOptions({ setFlags: AUTH_REQUIRED | AUTH_REVOCABLE | AUTH_CLAWBACK_ENABLED }),
  );
}

/** A holder opens a trustline to the asset. Under AUTH_REQUIRED it stays unusable until authorized. */
export function trustAsset(holder: Pick<Invoker, "submit">, asset: Asset): Promise<InvokeResult> {
  return holder.submit(Operation.changeTrust({ asset }));
}

/**
 * Makes sure the Stellar Asset Contract for the asset is deployed so it can be
 * used from Soroban. Checks first, so a real deploy failure is not mistaken for
 * "already there".
 */
export async function ensureAssetContract(
  issuer: Issuer,
  reader: Calls,
  asset: Asset,
  passphrase: string,
): Promise<{ contractId: string; deployed: boolean }> {
  const contractId = assetContractId(asset, passphrase);
  try {
    await reader.call(contractId, "symbol");
    return { contractId, deployed: false };
  } catch {
    await issuer.deployAssetContract(asset);
    return { contractId, deployed: true };
  }
}

/**
 * The issuer authorizes or revokes an address, a wallet or a pool contract.
 * This is the list the sac-auth hook reads.
 */
export function setAuthorization(
  issuer: Issuer,
  assetContract: string,
  who: string,
  authorized: boolean,
): Promise<InvokeResult> {
  return issuer.invoke(assetContract, "set_authorized", [
    new Address(who).toScVal(),
    nativeToScVal(authorized, { type: "bool" }),
  ]);
}

/** Issues new units, `amount` is in the asset's smallest unit (7 decimals for classic assets). */
export function mint(
  issuer: Issuer,
  assetContract: string,
  to: string,
  amount: bigint,
): Promise<InvokeResult> {
  return issuer.invoke(assetContract, "mint", [
    new Address(to).toScVal(),
    nativeToScVal(amount, { type: "i128" }),
  ]);
}

/** Pulls units back from any holder, including a pool. Needs AUTH_CLAWBACK_ENABLED on the issuer. */
export function clawback(
  issuer: Issuer,
  assetContract: string,
  from: string,
  amount: bigint,
): Promise<InvokeResult> {
  return issuer.invoke(assetContract, "clawback", [
    new Address(from).toScVal(),
    nativeToScVal(amount, { type: "i128" }),
  ]);
}
