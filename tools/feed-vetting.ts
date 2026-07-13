// Shared feed vetting for the blocklist builders (build-kanon, build-blocklist).
// Enforces the NON NÉGOCIABLE rule "isKnownLegitDomain > blocklist" (décision
// utilisateur 2026-07-05) at BUILD time: any feed entry whose registrable domain
// is in our curated `brands.legit` list is REJECTED (never inserted into the
// artifact) and reported for review. The vetting is on OUR curated list only —
// never Tranco (gamable, contains phishing). The blocklist engines carry a
// belt-and-suspenders runtime guard too (which also protects already-built
// artifacts); this build guard keeps NEW artifacts clean at the source.

import { normalize } from "../core/normalize.js";
import { isKnownLegitDomain } from "../core/brands.js";
import { insertKeys } from "../core/canonicalize.js";

export interface RejectedEntry {
  entry: string;
  registrable: string;
}

/** Registrable domain (eTLD+1) of a bare-host or full-URL feed entry. */
export function registrableOf(entry: string): string {
  try {
    return normalize(entry).registrableDomain;
  } catch {
    return "";
  }
}

/**
 * Turn feed entries into the SET of canonical blocklist keys, dropping any entry
 * whose registrable is a known-legit brand domain (returned separately, so the
 * caller can log them). Both blocklist builders share this so the vetting — and
 * therefore the guarantee — is identical across artifacts.
 */
export function collectFeedKeys(entries: Iterable<string>): {
  keys: Set<string>;
  rejected: RejectedEntry[];
} {
  const keys = new Set<string>();
  const rejected: RejectedEntry[] = [];
  for (const entry of entries) {
    const registrable = registrableOf(entry);
    if (registrable && isKnownLegitDomain(registrable)) {
      rejected.push({ entry, registrable });
      continue;
    }
    for (const k of insertKeys(entry)) keys.add(k);
  }
  return { keys, rejected };
}
