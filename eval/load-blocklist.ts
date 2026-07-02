import { readFileSync } from "node:fs";
import { BloomFilter } from "../core/bloom.js";

/**
 * Load a built blocklist artifact from disk (Node/eval side). The browser
 * platform fetches the same artifact over HTTPS and caches it in IndexedDB;
 * both paths end at BloomFilter.deserialize.
 */
export function loadBlocklistFromFile(path: string): BloomFilter {
  const artifact = JSON.parse(readFileSync(path, "utf8"));
  return BloomFilter.deserialize(artifact.filter);
}
