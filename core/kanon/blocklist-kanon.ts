import { lookupKeys } from "../canonicalize.js";
import { sha256hex, prefixOf } from "./hash.js";
import type { Confirmer } from "./confirmer.js";

export interface KAnonResult {
  /** Exact-confirmed known-bad. */
  bad: boolean;
  /** A confirmation lookup happened (a local prefix matched). */
  queried: boolean;
}

/**
 * Membership test with two stages:
 *   1. Local prefix filter — hash the URL's canonical keys, check their prefixes
 *      against a shipped prefix set. No network. For clean browsing this is where
 *      it ends (no leak).
 *   2. On a prefix match (rare), ask the Confirmer for the full hashes in that
 *      bucket and confirm by EXACT full-hash match.
 *
 * Result: no false positives (exact confirmation rejects prefix collisions), and
 * the only thing that ever leaves the device is a prefix, only on a match.
 */
export class KAnonymityBlocklist {
  constructor(
    private readonly prefixes: Set<string>,
    private readonly confirmer: Confirmer,
    private readonly prefixBytes = 4,
  ) {}

  async test(rawUrl: string): Promise<KAnonResult> {
    const keys = lookupKeys(rawUrl);
    if (keys.length === 0) return { bad: false, queried: false };

    const fulls = await Promise.all(keys.map(sha256hex));
    const matched = fulls
      .map((full) => ({ full, prefix: prefixOf(full, this.prefixBytes) }))
      .filter((m) => this.prefixes.has(m.prefix));

    if (matched.length === 0) return { bad: false, queried: false };

    const wantedPrefixes = [...new Set(matched.map((m) => m.prefix))];
    const buckets = await Promise.all(wantedPrefixes.map((p) => this.confirmer.confirm(p)));
    const known = new Set(buckets.flat());
    return { bad: matched.some((m) => known.has(m.full)), queried: true };
  }
}
