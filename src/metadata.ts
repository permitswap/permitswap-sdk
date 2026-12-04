import type { Calls } from "./reader.js";

export interface TokenMetadata {
  name: string;
  symbol: string;
  decimals: number;
}

const cache = new Map<string, TokenMetadata>();

/** Fetches token name, symbol and decimals from a SAC or SEP-41 contract. Results are cached for the lifetime of the process. */
export async function tokenMetadata(
  r: Calls,
  contractId: string,
): Promise<TokenMetadata> {
  const hit = cache.get(contractId);
  if (hit) return hit;

  const [name, symbol, decimals] = await Promise.all([
    r.call(contractId, "name"),
    r.call(contractId, "symbol"),
    r.call(contractId, "decimals"),
  ]);

  const meta: TokenMetadata = {
    name: String(name),
    symbol: String(symbol),
    decimals: Number(decimals),
  };
  cache.set(contractId, meta);
  return meta;
}

/** Clears the in-process metadata cache. Useful in tests. */
export function clearMetadataCache(): void {
  cache.clear();
}
