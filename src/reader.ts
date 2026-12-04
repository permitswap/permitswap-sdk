import {
  Account,
  BASE_FEE,
  Contract,
  TransactionBuilder,
  rpc,
  scValToNative,
  type xdr,
} from "@stellar/stellar-sdk";
import { classifyError, type KnownContracts } from "./errors.js";
import type { NetworkConfig } from "./network.js";

// the all zero key. Simulating a read does not need the source account to exist
// (checked against the public testnet rpc)
const READ_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

type Simulator = Pick<rpc.Server, "simulateTransaction">;

/** What the views need from a reader, so tests and other transports can stand in. */
export type Calls = { call(contractId: string, method: string, args?: xdr.ScVal[]): Promise<unknown> };

/** Calls contract functions through simulation, nothing is signed or sent. */
export class Reader {
  constructor(
    private readonly server: Simulator,
    private readonly passphrase: string,
    private readonly known: KnownContracts = {},
  ) {}

  static forNetwork(network: NetworkConfig, known: KnownContracts = {}): Reader {
    const server = new rpc.Server(network.rpcUrl, {
      allowHttp: network.rpcUrl.startsWith("http://"),
    });
    return new Reader(server, network.passphrase, known);
  }

  /** Tell the reader which contracts are the pool, hook and so on so errors resolve exactly. */
  withKnown(known: KnownContracts): Reader {
    return new Reader(this.server, this.passphrase, { ...this.known, ...known });
  }

  async call(contractId: string, method: string, args: xdr.ScVal[] = []): Promise<unknown> {
    const tx = new TransactionBuilder(new Account(READ_SOURCE, "0"), {
      fee: BASE_FEE,
      networkPassphrase: this.passphrase,
    })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(30)
      .build();

    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw classifyError(sim, this.known) ?? new Error(sim.error);
    }
    const retval = sim.result?.retval;
    return retval ? scValToNative(retval) : undefined;
  }
}

/**
 * Wraps a Calls-compatible reader with TTL-based caching.
 * Calls with the same contractId, method and arg count return the cached
 * value until the TTL expires. Use invalidate() to clear early.
 */
export class CachedReader implements Calls {
  private readonly cache = new Map<string, { value: unknown; expiresAt: number }>();

  constructor(
    private readonly inner: Calls,
    private readonly ttlMs = 10_000,
  ) {}

  async call(contractId: string, method: string, args: xdr.ScVal[] = []): Promise<unknown> {
    const key = `${contractId}:${method}:${args.length}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() < hit.expiresAt) return hit.value;
    const value = await this.inner.call(contractId, method, args);
    this.cache.set(key, { value, expiresAt: Date.now() + this.ttlMs });
    return value;
  }

  invalidate(contractId?: string): void {
    if (!contractId) {
      this.cache.clear();
      return;
    }
    for (const key of this.cache.keys()) {
      if (key.startsWith(contractId)) this.cache.delete(key);
    }
  }
}
