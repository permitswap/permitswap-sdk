// Quote a swap, check it would be allowed, then send it.
import { Keypair } from "@stellar/stellar-sdk";
import {
  Invoker,
  PermitswapError,
  PoolClient,
  Reader,
  TESTNET,
  diagnoseSwap,
  keypairSigner,
  quoteSwap,
} from "@permitswap/sdk";

const POOL = "C...pool";
const USDC_SAC = "C...usdc";

// the secret comes from your environment, never from source
const trader = Keypair.fromSecret(process.env["TRADER_SECRET"]!);

const reader = Reader.forNetwork(TESTNET);
const invoker = Invoker.forNetwork(TESTNET, keypairSigner(trader));

// 100 USDC, amounts are bigints in the smallest unit (7 decimals)
const amountIn = 100n * 10_000_000n;

const quote = await quoteSwap(reader, POOL, USDC_SAC, amountIn);
console.log(`you get ${quote.amountOut}, price impact ${quote.priceImpactBps} bps`);

// tells you why a swap would fail before anyone signs
const check = await diagnoseSwap(reader, POOL, {
  sender: trader.publicKey(),
  recipient: trader.publicKey(),
  tokenIn: USDC_SAC,
});
if (!check.ok) {
  for (const p of check.problems) console.log(p.code, p.message);
  process.exit(1);
}

try {
  const pool = new PoolClient(POOL, reader, invoker);
  const { hash, amountOut } = await pool.swap({ tokenIn: USDC_SAC, amountIn, slippageBps: 50 });
  console.log(`swapped, received ${amountOut} in ${hash}`);
} catch (e) {
  // contract refusals come back typed, with the contract that raised them
  if (e instanceof PermitswapError) console.log(e.contract, e.name, e.message);
  else throw e;
}
