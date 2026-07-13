// Parsed shapes of the build-kanon artifacts (tools/build-kanon.ts) and the
// glue that turns them into the `kanon` deps of `buildEngines`. LOADING is the
// caller's job (node:fs in the tools, fetch(runtime.getURL(...)) in the
// extension) so this file stays browser-agnostic.

import type { Confirmer } from "./confirmer.js";
import { LocalConfirmer } from "./confirmer.js";
import type { PrefixSet } from "./blocklist-kanon.js";
import { KanonBinary, KanonBinaryConfirmer } from "./binary.js";

/** dist/kanon/prefixes.json — client DB of the HTTP wiring (HttpConfirmer). */
export interface KanonPrefixesArtifact {
  prefixBytes: number;
  prefixes: string[];
}

/** dist/kanon/buckets.json — stays on the backend (kanon-server). */
export interface KanonBucketsArtifact {
  buckets: Record<string, string[]>;
}

/** What `EngineDeps.kanon` expects. */
export interface KanonDeps {
  prefixes: PrefixSet;
  confirmer: Confirmer;
  prefixBytes: number;
}

/**
 * Production wiring: prefixes shipped locally, confirmation through the given
 * confirmer (typically HttpConfirmer towards the backend — only a hash prefix
 * ever leaves the device, and only on a local prefix match).
 */
export function kanonDeps(pref: KanonPrefixesArtifact, confirmer: Confirmer): KanonDeps {
  return { prefixes: new Set(pref.prefixes), confirmer, prefixBytes: pref.prefixBytes };
}

/**
 * Fully-offline wiring (eval, dev, or bundling the buckets with the extension):
 * exact confirmation against a local bucket map — zero FP, zero network.
 */
export function localKanonDeps(
  pref: KanonPrefixesArtifact,
  buckets: KanonBucketsArtifact,
): KanonDeps {
  return kanonDeps(pref, new LocalConfirmer(buckets.buckets));
}

/**
 * Production wiring over the compact binary artifact (dist/kanon/kanon.bin):
 * the sorted truncated-hash array serves both the prefix filter and the exact
 * confirmation in place — zero FP, zero network, one memory copy.
 */
export function binaryKanonDeps(bytes: Uint8Array): KanonDeps {
  const bin = KanonBinary.parse(bytes);
  return { prefixes: bin, confirmer: new KanonBinaryConfirmer(bin), prefixBytes: bin.prefixBytes };
}
