// Read a liquidity position: shares owned, percentage of pool, and redeemable amounts.
import { lpBalance, lpSupply, poolConfig, quoteRemoveLiquidity, Reader, TESTNET } from "@permitswap/sdk";

const POOL = "C...pool";
const OWNER = "G...owner";

const reader = Reader.forNetwork(TESTNET);

const cfg = await poolConfig(reader, POOL);
const shares = await lpBalance(reader, cfg.lpToken, OWNER);
const supply = await lpSupply(reader, cfg.lpToken);

// Percentage of pool = (shares / supply) * 100, computed with integers
const percentage = supply > 0n ? (shares * 10000n) / supply : 0n;
const percentageStr = `${percentage / 100n}.${(percentage % 100n).toString().padStart(2, "0")}`;

const quote = await quoteRemoveLiquidity(reader, POOL, shares);

console.log(`LP shares: ${shares}`);
console.log(`Total supply: ${supply}`);
console.log(`Your share of pool: ${percentageStr}%`);
console.log(`Redeemable: ${quote.amountA} token A, ${quote.amountB} token B`);
