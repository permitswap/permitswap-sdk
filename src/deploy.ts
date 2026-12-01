import { Address, Operation, xdr } from "@stellar/stellar-sdk";
import type { Deployment } from "./deployments.js";
import type { Invoker } from "./tx.js";

type Deployer = Pick<Invoker, "invoke" | "invokeOperation" | "signer">;

// these helpers are for deploy scripts, they use node's Buffer and crypto
const fromHex = (h: string): Buffer => Buffer.from(h, "hex");

/** Uploads contract code and returns its hash as hex. */
export async function uploadWasm(d: Deployer, wasm: Uint8Array): Promise<string> {
  const res = await d.invokeOperation(Operation.uploadContractWasm({ wasm: Buffer.from(wasm) }));
  const hash = res.returnValue;
  if (!(hash instanceof Uint8Array)) throw new Error("the upload did not return a hash");
  return Buffer.from(hash).toString("hex");
}

/** Deploys an instance of uploaded code and returns its contract id. */
export async function deployContract(d: Deployer, wasmHashHex: string): Promise<string> {
  const res = await d.invokeOperation(
    Operation.createCustomContract({
      address: new Address(d.signer.publicKey),
      wasmHash: fromHex(wasmHashHex),
      salt: Buffer.from(crypto.getRandomValues(new Uint8Array(32))),
    }),
  );
  return String(res.returnValue);
}

export interface PermitswapWasm {
  pool: Uint8Array;
  lpToken: Uint8Array;
  sacAuthHook: Uint8Array;
  factory: Uint8Array;
}

/**
 * Deploys the whole system: uploads the pool and LP token code, deploys the
 * flagship hook and the factory, and points the factory at the pool code.
 * Same result as scripts/deploy.sh in permitswap-contracts.
 */
export async function deployPermitswap(
  d: Deployer,
  wasm: PermitswapWasm,
  network: string,
): Promise<Deployment> {
  const poolWasmHash = await uploadWasm(d, wasm.pool);
  const lpTokenWasmHash = await uploadWasm(d, wasm.lpToken);
  const sacAuthHook = await deployContract(d, await uploadWasm(d, wasm.sacAuthHook));
  const factory = await deployContract(d, await uploadWasm(d, wasm.factory));

  await d.invoke(factory, "initialize", [
    xdr.ScVal.scvBytes(fromHex(poolWasmHash)),
    xdr.ScVal.scvBytes(fromHex(lpTokenWasmHash)),
  ]);
  return { network, factory, sacAuthHook, poolWasmHash, lpTokenWasmHash };
}
