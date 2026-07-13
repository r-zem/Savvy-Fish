import { lookupKeys } from "../canonicalize.js";
import { sha256hex, prefixOf } from "./hash.js";
import type { Confirmer } from "./confirmer.js";

export interface KAnonResult {
  /** Exact-confirmed known-bad. */
  bad: boolean;
  /** A confirmation lookup happened (a local prefix matched). */
  queried: boolean;
}

/** Read-only membership over hash prefixes: a Set<string> (JSON artifacts) or
 * a KanonBinary view over kanon.bin — the blocklist only ever calls .has(). */
export interface PrefixSet {
  has(prefix: string): boolean;
}

/** Un hash « confirmé » doit matcher sur AU MOINS 8 octets (16 hex). Les
 * confirmers peuvent renvoyer des hashes tronqués (kanon.bin), jamais plus
 * courts : sans ce plancher, une réponse réduite au préfixe (confirmer bogué
 * ou serveur hostile) transformerait chaque collision de préfixe en faux
 * positif bloquant — in-silençable par construction. */
const MIN_CONFIRM_HEX = 8 * 2;

/**
 * Membership test with two stages:
 *   1. Local prefix filter — hash the URL's canonical keys, check their prefixes
 *      against a shipped prefix set. No network. For clean browsing this is where
 *      it ends (no leak).
 *   2. On a prefix match (rare), ask the Confirmer for the known-bad hashes in
 *      that bucket and confirm by EXACT match — on the full hash (JSON
 *      artifacts, HttpConfirmer) or on a >= 8-byte truncation (kanon.bin).
 *
 * Result: no false positives (exact confirmation rejects prefix collisions —
 * ~2^-64 residual odds with 8-byte truncation), and the only thing that ever
 * leaves the device is a prefix, only on a match.
 */
export class KAnonymityBlocklist {
  constructor(
    private readonly prefixes: PrefixSet,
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
    // startsWith couvre les deux formes : hash complet (égalité) et tronqué.
    const known = buckets.flat().filter((h) => h.length >= MIN_CONFIRM_HEX);
    return { bad: matched.some((m) => known.some((h) => m.full.startsWith(h))), queried: true };
  }
}
