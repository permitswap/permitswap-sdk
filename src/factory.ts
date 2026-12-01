import { Address, nativeToScVal } from "@stellar/stellar-sdk";
import type { Deployment } from "./deployments.js";
import type { Calls } from "./reader.js";
import type { Invoker } from "./tx.js";
import { getPool, listPools, poolConfig, poolCount, type PoolConfig } from "./views.js";

export interface CreatePoolParams {
  tokenA: string;
  tokenB: string;
  /** the hook that governs the pool, fixed for its lifetime */
  hook: string;
  feeBps: number;
}

export interface PoolInfo extends PoolConfig {
  pool: string;
}

export class FactoryClient {
  constructor(
    readonly factoryId: string,
    private readonly reader: Calls,
    private readonly invoker: Pick<Invoker, "invoke">,
  ) {}

  static fromDeployment(
    deployment: Deployment,
    reader: Calls,
    invoker: Pick<Invoker, "invoke">,
  ): FactoryClient {
    return new FactoryClient(deployment.factory, reader, invoker);
  }

  /**
   * Deploys the pool and its LP token and registers the pool with its hook,
   * all in one transaction. Token order does not matter. Under AUTH_REQUIRED
   * the issuer still has to authorize the new pool before it can hold the asset.
   */
  async createPool(p: CreatePoolParams): Promise<{ hash: string; pool: string }> {
    const res = await this.invoker.invoke(this.factoryId, "create_pool", [
      new Address(p.tokenA).toScVal(),
      new Address(p.tokenB).toScVal(),
      new Address(p.hook).toScVal(),
      nativeToScVal(p.feeBps, { type: "u32" }),
    ]);
    return { hash: res.hash, pool: String(res.returnValue) };
  }

  find(p: CreatePoolParams): Promise<string | undefined> {
    return getPool(this.reader, this.factoryId, p.tokenA, p.tokenB, p.hook, p.feeBps);
  }

  count(): Promise<number> {
    return poolCount(this.reader, this.factoryId);
  }

  list(start = 0, limit = 50): Promise<string[]> {
    return listPools(this.reader, this.factoryId, start, limit);
  }

  async all(pageSize = 50): Promise<string[]> {
    const out: string[] = [];
    for (let start = 0; ; start += pageSize) {
      const page = await this.list(start, pageSize);
      out.push(...page);
      if (page.length < pageSize) return out;
    }
  }

  /** Every pool in this factory that trades the pair, whatever its hook or fee. */
  async poolsFor(tokenA: string, tokenB: string): Promise<PoolInfo[]> {
    const found: PoolInfo[] = [];
    for (const pool of await this.all()) {
      const cfg = await poolConfig(this.reader, pool);
      const pair = new Set([cfg.tokenA, cfg.tokenB]);
      if (pair.has(tokenA) && pair.has(tokenB)) found.push({ pool, ...cfg });
    }
    return found;
  }
}
