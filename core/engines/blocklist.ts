import type { Engine, NormalizedTarget, Signal } from "../types.js";
import { BloomFilter } from "../bloom.js";
import { lookupKeys } from "../canonicalize.js";

/**
 * PHASE 2. Tests the visited URL against a Bloom filter built from
 * PhishTank / OpenPhish / URLhaus. Purely local: no network, no leak.
 *
 * A match is high-confidence, so it scores as a block. The ~0.1% Bloom
 * false-positive rate is the cost of zero network calls; the k-anonymity engine
 * (core/engines/blocklist-kanon.ts) is the zero-false-positive alternative,
 * adding an exact confirmation that leaks only a hash prefix.
 */
export class BlocklistEngine implements Engine {
  readonly name = "blocklist";
  readonly mayLeakData = false;
  readonly bypassableByAllowlist = false; // certainty engine: runs even if allowlisted

  constructor(private readonly filter: BloomFilter) {}

  async analyze(target: NormalizedTarget): Promise<Signal[]> {
    const hit = lookupKeys(target.rawUrl).some((k) => this.filter.test(k));
    if (!hit) return [];
    return [
      {
        engine: this.name,
        kind: "blocklist.feed_match",
        severity: 0.95,
        weight: 0.95,
        detail:
          "URL ou hôte présent dans les flux de phishing/malware connus (PhishTank, OpenPhish, URLhaus)",
      },
    ];
  }
}
