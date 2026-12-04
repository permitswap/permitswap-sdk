# API Reference

All exports from `@permitswap/sdk`.

## Classes

| Name | Description | On-chain |
|------|-------------|----------|
| `Reader` | Calls contract functions through RPC simulation. Nothing is signed or sent. | Simulation |
| `CachedReader` | Wraps `Reader` with TTL-based caching. Same interface as `Reader`. | Simulation |
| `Invoker` | Builds, simulates, signs and sends one contract call per `invoke` call. | Send |
| `PoolClient` | Trades and liquidity operations for one pool. Quotes before every call. | Send |
| `FactoryClient` | Creates pools and reads factory state. | Simulation + Send |
| `PermitswapError` | Typed error carrying the error code, contract name, and all candidates. | - |
| `ConfirmationTimeoutError` | Thrown when a sent transaction is not confirmed within `pollAttempts`. | - |
| `MathError` | Thrown by client-side math helpers for invalid inputs or overflow. | - |

## View functions (simulation only)

| Name | Description |
|------|-------------|
| `poolConfig(r, pool)` | Returns token addresses, hook, LP token and fee for a pool. |
| `poolReserves(r, pool)` | Returns live token balances as `[reserveA, reserveB]`. |
| `lpSupply(r, lpToken)` | Returns the LP token total supply. |
| `lpBalance(r, lpToken, owner)` | Returns an owner's LP token balance. |
| `poolCleared(r, hook, pool)` | Returns true once the issuer has authorized the pool. |
| `quoteSwap(r, pool, tokenIn, amountIn)` | Quotes an exact-in swap off live reserves. |
| `quoteAddLiquidity(r, pool, desiredA, desiredB)` | Quotes what a deposit takes and mints. |
| `quoteRemoveLiquidity(r, pool, shares)` | Quotes what burning shares pays out. |
| `spotPrice(r, pool, decimalsA?, decimalsB?)` | Returns the pool's spot price as a decimal string scaled to 7 places. |
| `getPool(r, factory, tokenA, tokenB, hook, feeBps)` | Finds a pool by its parameters. |
| `poolCount(r, factory)` | Returns the total number of pools in a factory. |
| `listPools(r, factory, start?, limit?)` | Returns a page of pool addresses. |

## Math helpers (local, no network)

| Name | Description |
|------|-------------|
| `getAmountOut(amountIn, reserveIn, reserveOut, feeBps)` | Exact-in output, mirrors the on-chain formula. |
| `minAmountOut(amountOut, slippageBps)` | Applies a slippage tolerance to a quoted amount. |
| `priceImpactBps(amountIn, amountOut, reserveIn, reserveOut)` | Price impact in basis points. |
| `mulDiv(a, b, c)` | 256-bit multiply-divide, mirrors the on-chain helper. |
| `isqrt(n)` | Integer square root, mirrors the on-chain helper. |
| `initialShares(amountA, amountB)` | Shares minted by the first deposit. |
| `sharesForDeposit(amountA, amountB, rA, rB, supply)` | Shares for a deposit into an existing pool. |
| `amountsForShares(shares, rA, rB, supply)` | Token amounts returned when burning shares. |
| `optimalAmounts(desiredA, desiredB, rA, rB)` | Deposit amounts that match the pool ratio exactly. |

## Token helpers

| Name | Description | On-chain |
|------|-------------|----------|
| `tokenMetadata(r, contractId)` | Fetches name, symbol and decimals. Results cached per process. | Simulation |
| `clearMetadataCache()` | Clears the in-process token metadata cache. | - |

## Event decoding

| Name | Description |
|------|-------------|
| `decodePoolEvent(raw)` | Decodes an XDR event into a typed `PoolEvent`. Returns `undefined` for non-pool events. |
| `PoolEvent` | Discriminated union: `SwappedEvent`, `LiquidityAddedEvent`, `LiquidityRemovedEvent`. |

## Error utilities

| Name | Description |
|------|-------------|
| `classifyError(input, known?)` | Turns a failed simulation or thrown error into a `PermitswapError`. |
| `parseContractError(input)` | Extracts the raw error code and contract id from any error shape. |
| `candidates(code)` | Lists every contract and name that could have produced a given error code. |
| `ERROR_CODES` | The full code-to-name map per contract, mirrors the Rust `#[contracterror]` enums. |

## Network and deployment

| Name | Description |
|------|-------------|
| `TESTNET` | Network config for Stellar testnet. |
| `MAINNET` | Network config for Stellar mainnet. |
| `loadDeployment(path)` | Reads a deployment JSON file from disk. |
| `keypairSigner(keypair)` | Wraps a `Keypair` as a `Signer`. |
| `xdrSigner(publicKey, passphrase, signXdr)` | Wraps a wallet callback as a `Signer`. |
