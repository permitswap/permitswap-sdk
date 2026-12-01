// What an issuer does to put a regulated asset into a pool.
import { Asset, Keypair } from "@stellar/stellar-sdk";
import {
  Invoker,
  Reader,
  TESTNET,
  assetContractId,
  clawback,
  ensureAssetContract,
  keypairSigner,
  setAuthorization,
  setUpRegulatedIssuer,
} from "@permitswap/sdk";

const issuerKey = Keypair.fromSecret(process.env["ISSUER_SECRET"]!);
const issuer = Invoker.forNetwork(TESTNET, keypairSigner(issuerKey));
const reader = Reader.forNetwork(TESTNET);

const rwa = new Asset("RWA", issuerKey.publicKey());
const sac = assetContractId(rwa, TESTNET.passphrase);

// once, before anyone holds the asset: required, revocable, clawback
await setUpRegulatedIssuer(issuer);
await ensureAssetContract(issuer, reader, rwa, TESTNET.passphrase);

// clear a wallet, then clear the pool so it can hold the asset
await setAuthorization(issuer, sac, "G...wallet", true);
await setAuthorization(issuer, sac, "C...pool", true);

// later: drop a wallet, or pull units back out of the pool
await setAuthorization(issuer, sac, "G...wallet", false);
await clawback(issuer, sac, "C...pool", 100n * 10_000_000n);
