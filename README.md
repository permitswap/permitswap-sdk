# permitswap-sdk

TypeScript SDK and router for permitswap pools, the hookable AMM for regulated assets on Stellar.

It reads pools, quotes swaps with the same integer math the contract uses, builds and sends the transactions, tells a UI why a swap would be refused before anyone signs, picks the best route across pools, and covers what an issuer needs to put a regulated asset into a pool. The contracts live in `permitswap-contracts`.

Amounts are `bigint` in the smallest unit of the asset, which is 7 decimals for classic assets.

## Install

Not on npm yet. From a checkout:

```sh
pnpm install
pnpm build
```

It needs `@stellar/stellar-sdk` 17 and Node 20 or newer. See [CONTRIBUTING.md](CONTRIBUTING.md) for the full development guide.

## The pieces

| You want to | Use |
|---|---|
| Read pools, balances, reserves | `Reader`, `poolConfig`, `poolReserves`, `lpBalance`, `poolCleared` |
| Know what a trade or deposit gives | `quoteSwap`, `quoteAddLiquidity`, `quoteRemoveLiquidity`, `math.ts` |
| Swap and move liquidity | `PoolClient` with an `Invoker` |
| Create and find pools | `FactoryClient` |
| Check a swap would be allowed | `diagnoseSwap`, `diagnoseAddLiquidity`, `diagnoseRemoveLiquidity`, `diagnoseLpTransfer` |
| Choose between pools or hop through a middle token | `Router` |
| Sign with a key or a wallet | `keypairSigner`, `xdrSigner` |
| Turn a refusal into something readable | `PermitswapError`, `classifyError` |
| Set up a regulated asset | `setUpRegulatedIssuer`, `setAuthorization`, `mint`, `clawback` |
| Deploy the contracts | `deployPermitswap` |

## Quote and swap

```ts
const reader = Reader.forNetwork(TESTNET);
const invoker = Invoker.forNetwork(TESTNET, keypairSigner(trader));

const quote = await quoteSwap(reader, POOL, USDC_SAC, 100n * 10_000_000n);
const pool = new PoolClient(POOL, reader, invoker);
const { amountOut } = await pool.swap({ tokenIn: USDC_SAC, amountIn: 100n * 10_000_000n, slippageBps: 50 });
```

Every `PoolClient` call takes a fresh quote and sets the on-chain minimum from your slippage, so the contract refuses the trade if the price has moved further than you allowed. Pass `minOut` to set the floor yourself. See [examples/quote-and-swap.ts](examples/quote-and-swap.ts).

A quote assumes the pool's base fee. A hook that changes the fee per swap can charge something else, so treat the quote as an estimate and rely on the slippage floor.

## Reading a liquidity position

```ts
const cfg = await poolConfig(reader, POOL);
const shares = await lpBalance(reader, cfg.lpToken, OWNER);
const supply = await lpSupply(reader, cfg.lpToken);
const quote = await quoteRemoveLiquidity(reader, POOL, shares);
```

This shows the LP shares owned, the percentage of the pool, and the token amounts they redeem for. See [examples/position.ts](examples/position.ts).

## Finding out why something would fail

Regulated pools refuse addresses the issuer has not authorized. The pre-flight reads the issuer's list through the asset contracts and returns every reason a swap, deposit, withdrawal or share transfer would be turned away, including a new pool that is still waiting for the issuer to authorize it.

```ts
const check = await diagnoseSwap(reader, POOL, { sender, recipient, tokenIn });
if (!check.ok) check.problems.forEach((p) => console.log(p.code, p.message));
```

A wallet that never opened a trustline to the asset is reported as `NO_TRUSTLINE`, the asset contract would revert for it. The checks mirror the `sac-auth-hook` policy. The chain has the last word, and a pool with a different hook may apply other rules.

## Errors

Contract errors are numbers, and each contract numbers its own, so `#2` can mean a hook refusing a recipient or a pool that is not initialized. The testnet RPC does not put the contract in the error text, but its diagnostic events do. `classifyError` reads those events and returns a `PermitswapError` carrying the contract that raised it and a readable name. An error raised by some other contract, such as an asset contract refusing a transfer, is left unlabeled rather than guessed at.

```ts
try {
  await pool.swap({ tokenIn, amountIn });
} catch (e) {
  if (e instanceof PermitswapError) console.log(e.contract, e.name); // hook RecipientNotAuthorized
}
```

Pass the contract ids you know (`invoker.withKnown({ pool, hook, factory, lpToken })`) so errors resolve exactly.

## Signing

`Invoker` builds, simulates, signs, sends and waits for one contract call. The signer is the transaction source, so any authorization a call asks of that same address is covered by the transaction signature. Calls that need a different address to authorize are not handled.

For a browser wallet, wrap its XDR signing function with `xdrSigner`, see [examples/wallet-signer.ts](examples/wallet-signer.ts).

## Routing

`Router` prices every pool you give it for a pair, and two-hop routes through any token the pools share, and returns the one that pays out the most. Give it a sender and recipient and it skips pools they would be refused by.

Soroban allows one contract call per transaction, so a two-hop route is two transactions. It is not atomic: if the second hop fails you are left holding the middle token. See [examples/router.ts](examples/router.ts).

## Issuers

`setUpRegulatedIssuer` turns on authorization required, revocable and clawback for the signing account. These flags apply to trustlines created after they are set, so do it before anyone holds the asset. `setAuthorization` is the list the hook reads. A pool address has to be authorized like any other holder before it can take the asset. See [examples/regulated-issuer.ts](examples/regulated-issuer.ts).

## Tests

```sh
pnpm test        # unit tests, no network
pnpm typecheck
pnpm e2e         # the whole story on the public testnet
```

The math tests replay 600 cases computed by the contract's own Rust code (`test/fixtures/contract-math.json`), so a quote matches what the pool will do.

`pnpm e2e` creates throwaway accounts from friendbot, deploys the contracts from `../permitswap-contracts/target/wasm32v1-none/release` (build them first with stellar-cli 30 or newer, or set `PERMITSWAP_WASM_DIR`), then runs an issuer setup, pool creation, liquidity, a swap, the refusals, an issuer clawback and a withdrawal, asserting each step. Keys live in memory and are never printed.

## License

Apache-2.0
