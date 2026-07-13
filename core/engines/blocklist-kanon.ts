import type { Engine, NormalizedTarget, Signal } from "../types.js";
import { KAnonymityBlocklist } from "../kanon/blocklist-kanon.js";
import { isKnownLegitDomain } from "../brands.js";

/**
 * Drop-in replacement for the Bloom BlocklistEngine, using k-anonymity:
 * exact confirmation means no false positives, and a confirmation query leaks
 * only a hash prefix (and only when a local prefix matches). mayLeakData tracks
 * the confirmer; a query emits a zero-severity marker so the privacy budget
 * counts the (prefix-only) call.
 */
export class KAnonBlocklistEngine implements Engine {
  readonly name = "blocklist";
  readonly bypassableByAllowlist = false; // certainty engine: runs even if allowlisted
  readonly mayLeakData: boolean;

  constructor(private readonly kanon: KAnonymityBlocklist, confirmerLeaks: boolean) {
    this.mayLeakData = confirmerLeaks;
  }

  async analyze(target: NormalizedTarget): Promise<Signal[]> {
    // `isKnownLegitDomain` > blocklist, NON NÉGOCIABLE (décision utilisateur
    // 2026-07-05) : notre liste curatée `brands.legit` prime sur TOUTE entrée de
    // feed. Ceinture-bretelles au runtime — protège aussi les artefacts déjà
    // construits (feed empoisonné : www.google.com host-nu banni). Le build
    // rejette déjà ces entrées (build-kanon/build-blocklist) ; ceci couvre l'existant.
    if (isKnownLegitDomain(target.registrableDomain)) return [];

    const r = await this.kanon.test(target.rawUrl);
    const signals: Signal[] = [];
    if (r.bad) {
      signals.push({
        engine: this.name,
        kind: "blocklist.feed_match",
        severity: 0.95,
        weight: 0.95,
        detail: "URL confirmée dans les flux connus (confirmation exacte k-anonymity)",
        leaked: r.queried && this.mayLeakData,
      });
    } else if (r.queried && this.mayLeakData) {
      signals.push({
        engine: this.name,
        kind: "blocklist.kanon_query",
        severity: 0,
        weight: 0,
        detail: "Requête de confirmation envoyée (préfixe de hash uniquement)",
        leaked: true,
      });
    }
    return signals;
  }
}
