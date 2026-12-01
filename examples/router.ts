// Find the best route across every pool of a factory, then run it.
import { Keypair } from "@stellar/stellar-sdk";
import {
  FactoryClient,
  Invoker,
  Reader,
  Router,
  TESTNET,
  keypairSigner,
  parseDeployment,
} from "@permitswap/sdk";
import { readFileSync } from "node:fs";

const deployment = parseDeployment(JSON.parse(readFileSync("deployments/testnet.json", "utf8")));
const me = Keypair.fromSecret(process.env["TRADER_SECRET"]!);

const reader = Reader.forNetwork(TESTNET);
const invoker = Invoker.forNetwork(TESTNET, keypairSigner(me));

const factory = FactoryClient.fromDeployment(deployment, reader, invoker);
const router = new Router(reader, await factory.all());

// passing sender and recipient leaves out pools this trader would be refused by
const route = await router.quote("C...rwa", "C...usdc", 500n * 10_000_000n, {
  sender: me.publicKey(),
  recipient: me.publicKey(),
});
if (!route) throw new Error("no route");

console.log(route.hops.map((h) => `${h.pool} ${h.amountIn} -> ${h.amountOut}`));

// a two-hop route is two transactions, not atomic
const { hashes, amountOut } = await router.swap(invoker, route, { slippageBps: 50 });
console.log(`received ${amountOut}`, hashes);
