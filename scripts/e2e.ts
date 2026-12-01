// Runs the whole story on the public testnet with throwaway accounts.
//   pnpm e2e
// Needs the contracts built first: `make build` in permitswap-contracts with
// stellar-cli 30 or newer. Set PERMITSWAP_WASM_DIR if they live somewhere else.
// Keys are generated here, held in memory and never printed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Address, Asset, Keypair, Operation, nativeToScVal, rpc } from "@stellar/stellar-sdk";
import {
  FactoryClient,
  Invoker,
  PermitswapError,
  PoolClient,
  Reader,
  TESTNET,
  assetContractId,
  diagnoseAddLiquidity,
  diagnoseLpTransfer,
  diagnoseSwap,
  ensureAssetContract,
  keypairSigner,
  lpBalance,
  mint,
  poolCleared,
  poolConfig,
  poolReserves,
  quoteRemoveLiquidity,
  quoteSwap,
  setAuthorization,
  setUpRegulatedIssuer,
  clawback,
} from "../src/index.js";
import { deployPermitswap } from "../src/deploy.js";

const UNIT = 10_000_000n; // 7 decimals
const wasmDir = resolve(
  process.env["PERMITSWAP_WASM_DIR"] ?? "../permitswap-contracts/target/wasm32v1-none/release",
);
const wasm = (name: string) => new Uint8Array(readFileSync(resolve(wasmDir, `permitswap_${name}.wasm`)));

const explorer = (kind: "contract" | "tx", id: string) =>
  `https://stellar.expert/explorer/testnet/${kind}/${id}`;

let n = 0;
async function step<T>(title: string, fn: () => Promise<T>): Promise<T> {
  n += 1;
  const started = Date.now();
  process.stdout.write(`${String(n).padStart(2, "0")} ${title} ... `);
  try {
    const out = await fn();
    console.log(`ok (${((Date.now() - started) / 1000).toFixed(1)}s)`);
    return out;
  } catch (e) {
    console.log("FAILED");
    throw e;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fund(publicKey: string): Promise<void> {
  let funded = false;
  for (let attempt = 1; attempt <= 6 && !funded; attempt++) {
    try {
      funded = (await fetch(`https://friendbot.stellar.org/?addr=${publicKey}`)).ok;
    } catch {
      // friendbot is flaky, try again
    }
    if (!funded) await sleep(2_000 * attempt);
  }
  if (!funded) throw new Error(`friendbot would not fund ${publicKey}`);

  // the rpc can trail friendbot by a ledger, wait until it can see the account
  const server = new rpc.Server(TESTNET.rpcUrl);
  for (let i = 0; i < 20; i++) {
    try {
      await server.getAccount(publicKey);
      return;
    } catch {
      await sleep(1_500);
    }
  }
  throw new Error(`the rpc never saw ${publicKey}`);
}

async function rejected(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (e) {
    return e;
  }
  throw new Error("expected this to be refused, but it went through");
}

const addr = (a: string) => new Address(a).toScVal();
const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });

async function main() {
  const reader = Reader.forNetwork(TESTNET);
  const keys = {
    deployer: Keypair.random(),
    rwaIssuer: Keypair.random(),
    usdIssuer: Keypair.random(),
    alice: Keypair.random(),
    bob: Keypair.random(),
    mallory: Keypair.random(),
  };
  const as = (kp: Keypair) => Invoker.forNetwork(TESTNET, keypairSigner(kp));
  const pub = (kp: Keypair) => kp.publicKey();
  const hashes: string[] = [];
  const track = <T extends { hash: string }>(r: T): T => {
    hashes.push(r.hash);
    return r;
  };

  await step("fund six throwaway accounts from friendbot", async () => {
    for (const kp of Object.values(keys)) await fund(pub(kp));
  });

  const deployment = await step("deploy pool, lp token, hook and factory", () =>
    deployPermitswap(
      as(keys.deployer),
      {
        pool: wasm("pool"),
        lpToken: wasm("lp_token"),
        sacAuthHook: wasm("sac_auth_hook"),
        factory: wasm("factory"),
      },
      "testnet",
    ),
  );
  const known = { hook: deployment.sacAuthHook, factory: deployment.factory };

  const rwa = new Asset("RWA", pub(keys.rwaIssuer));
  const usd = new Asset("USDX", pub(keys.usdIssuer));
  const rwaSac = assetContractId(rwa, TESTNET.passphrase);
  const usdSac = assetContractId(usd, TESTNET.passphrase);

  await step("issuer turns on required, revocable and clawback", async () => {
    track(await setUpRegulatedIssuer(as(keys.rwaIssuer)));
  });

  await step("deploy the asset contracts for RWA and USDX", async () => {
    await ensureAssetContract(as(keys.rwaIssuer), reader, rwa, TESTNET.passphrase);
    await ensureAssetContract(as(keys.usdIssuer), reader, usd, TESTNET.passphrase);
  });

  await step("alice, bob and mallory open trustlines", async () => {
    for (const who of [keys.alice, keys.bob, keys.mallory]) {
      track(await as(who).submit(Operation.changeTrust({ asset: rwa }), Operation.changeTrust({ asset: usd })));
    }
  });

  await step("issuer authorizes alice and bob for RWA, mallory is left out", async () => {
    const issuer = as(keys.rwaIssuer);
    track(await setAuthorization(issuer, rwaSac, pub(keys.alice), true));
    track(await setAuthorization(issuer, rwaSac, pub(keys.bob), true));
  });

  await step("issue RWA to alice and bob, USDX to all three", async () => {
    const rwaInv = as(keys.rwaIssuer);
    const usdInv = as(keys.usdIssuer);
    track(await mint(rwaInv, rwaSac, pub(keys.alice), 10_000n * UNIT));
    track(await mint(rwaInv, rwaSac, pub(keys.bob), 1_000n * UNIT));
    track(await mint(usdInv, usdSac, pub(keys.alice), 10_000n * UNIT));
    track(await mint(usdInv, usdSac, pub(keys.bob), 1_000n * UNIT));
    track(await mint(usdInv, usdSac, pub(keys.mallory), 1_000n * UNIT));
  });

  const pool = await step("create the pool through the factory", async () => {
    const factory = FactoryClient.fromDeployment(deployment, reader, as(keys.deployer));
    const res = track(
      await factory.createPool({ tokenA: rwaSac, tokenB: usdSac, hook: deployment.sacAuthHook, feeBps: 30 }),
    );
    return res.pool;
  });
  const cfg = await poolConfig(reader, pool);
  const allKnown = { ...known, pool, lpToken: cfg.lpToken };
  const r = reader.withKnown(allKnown);
  const asK = (kp: Keypair) => as(kp).withKnown(allKnown);
  const balance = async (token: string, who: string) =>
    (await r.call(token, "balance", [addr(who)])) as bigint;

  await step("the new pool waits for the issuer, and says so", async () => {
    assert.equal(await poolCleared(r, deployment.sacAuthHook, pool), false);
    const d = await diagnoseAddLiquidity(r, pool, { provider: pub(keys.alice), lpRecipient: pub(keys.alice) });
    assert.ok(d.problems.some((p) => p.code === "POOL_NOT_CLEARED"));
    const attempt = new PoolClient(pool, r, asK(keys.alice)).addLiquidity({
      amountA: 100n * UNIT,
      amountB: 100n * UNIT,
    });
    await rejected(attempt);
  });

  await step("issuer authorizes the pool", async () => {
    track(await setAuthorization(as(keys.rwaIssuer), rwaSac, pool, true));
    assert.equal(await poolCleared(r, deployment.sacAuthHook, pool), true);
  });

  // token a and b are whichever sorts first, so work in terms of the asset contracts
  const reserveOf = async (token: string) => {
    const [ra, rb] = await poolReserves(r, pool);
    return token === cfg.tokenA ? ra : rb;
  };

  const sharesAlice = await step("alice adds 5,000 RWA and 5,000 USDX", async () => {
    // equal amounts either way round, so it doesn't matter which asset sorts first
    const amounts = { amountA: 5_000n * UNIT, amountB: 5_000n * UNIT };
    const res = track(await new PoolClient(pool, r, asK(keys.alice)).addLiquidity(amounts));
    assert.ok(res.shares > 0n);
    assert.equal(await reserveOf(rwaSac), 5_000n * UNIT);
    assert.equal(await reserveOf(usdSac), 5_000n * UNIT);
    return res.shares;
  });

  await step("bob swaps 100 USDX for RWA and gets what was quoted", async () => {
    const quote = await quoteSwap(r, pool, usdSac, 100n * UNIT);
    const before = await balance(rwaSac, pub(keys.bob));
    const res = track(
      await new PoolClient(pool, r, asK(keys.bob)).swap({ tokenIn: usdSac, amountIn: 100n * UNIT, slippageBps: 10 }),
    );
    assert.equal(res.amountOut, quote.amountOut);
    assert.equal((await balance(rwaSac, pub(keys.bob))) - before, quote.amountOut);
  });

  await step("mallory is refused as a recipient, and the pre-flight said so", async () => {
    const d = await diagnoseSwap(r, pool, {
      sender: pub(keys.mallory),
      recipient: pub(keys.mallory),
      tokenIn: usdSac,
    });
    assert.deepEqual(
      d.problems.map((p) => p.code),
      ["RECIPIENT_NOT_AUTHORIZED"],
    );
    const err = await rejected(
      new PoolClient(pool, r, asK(keys.mallory)).swap({ tokenIn: usdSac, amountIn: 10n * UNIT }),
    );
    assert.ok(err instanceof PermitswapError, String(err));
    assert.equal(err.contract, "hook");
    assert.equal(err.name, "RecipientNotAuthorized");
  });

  await step("lp shares cannot be sent to mallory but can go to bob", async () => {
    const alice = asK(keys.alice);
    const d = await diagnoseLpTransfer(r, pool, { from: pub(keys.alice), to: pub(keys.mallory) });
    assert.equal(d.ok, false);
    const err = await rejected(
      alice.invoke(cfg.lpToken, "transfer", [addr(pub(keys.alice)), addr(pub(keys.mallory)), i128(10n * UNIT)]),
    );
    assert.ok(err instanceof PermitswapError, String(err));
    assert.equal(err.contract, "hook");
    assert.equal(await lpBalance(r, cfg.lpToken, pub(keys.mallory)), 0n);

    track(await alice.invoke(cfg.lpToken, "transfer", [addr(pub(keys.alice)), addr(pub(keys.bob)), i128(10n * UNIT)]));
    assert.equal(await lpBalance(r, cfg.lpToken, pub(keys.bob)), 10n * UNIT);
  });

  await step("issuer claws back 200 RWA from the pool and swaps still price off what is left", async () => {
    const before = await reserveOf(rwaSac);
    track(await clawback(as(keys.rwaIssuer), rwaSac, pool, 200n * UNIT));
    assert.equal(await reserveOf(rwaSac), before - 200n * UNIT);

    const quote = await quoteSwap(r, pool, usdSac, 50n * UNIT);
    const res = track(
      await new PoolClient(pool, r, asK(keys.bob)).swap({ tokenIn: usdSac, amountIn: 50n * UNIT, slippageBps: 10 }),
    );
    assert.equal(res.amountOut, quote.amountOut);
  });

  await step("alice exits and takes her share of what is left", async () => {
    const owned = await lpBalance(r, cfg.lpToken, pub(keys.alice));
    assert.equal(owned, sharesAlice - 10n * UNIT);
    const quote = await quoteRemoveLiquidity(r, pool, owned);
    const res = track(await new PoolClient(pool, r, asK(keys.alice)).removeLiquidity({ shares: owned }));
    assert.ok(quote.amountA > 0n && quote.amountB > 0n);
    assert.equal(res.amountA, quote.amountA);
    assert.equal(res.amountB, quote.amountB);
    assert.equal(await lpBalance(r, cfg.lpToken, pub(keys.alice)), 0n);
  });

  console.log("\nAll steps passed.\n");
  console.log(`factory ${explorer("contract", deployment.factory)}`);
  console.log(`hook    ${explorer("contract", deployment.sacAuthHook)}`);
  console.log(`pool    ${explorer("contract", pool)}`);
  console.log(`${hashes.length} transactions, first ${explorer("tx", hashes[0] ?? "")}`);
}

main().catch((e: unknown) => {
  console.error(e);
  process.exit(1);
});
