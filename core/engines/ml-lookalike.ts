import type { Engine, NormalizedTarget, Signal } from "../types.js";
import type { Classifier } from "../ml/tree-model.js";
import { FeatureExtractor } from "../lookalike/features.js";
import { isKnownLegitDomain } from "../brands.js";

/**
 * PHASE 4. Runs the trained model on the visited domain's features and emits a
 * probabilistic signal. Local, so mayLeakData = false.
 *
 * It complements the deterministic lookalike engine: that one catches the clear
 * cases with near-zero false positives, while the model is meant to extend
 * recall to the fuzzier squats (edit distance 2+, odd-looking domains). Because
 * the model is probabilistic, its signal corroborates rather than auto-blocks —
 * confident-but-alone it reaches "caution"; combined with other signals it can
 * tip to "block".
 */
/**
 * Forme d'entrée ML — host seul, EXACTEMENT la forme du corpus d'entraînement.
 * `ingest-corpus.ts` produit du `https://<hostname>` nu (pas de chemin, pas de
 * query, pas de slash final) : le modèle n'a donc JAMAIS appris ce qui suit le
 * host. Lui passer `rawUrl` complet est hors-distribution — mesuré : sorties
 * saturées p≈1 sur des URLs légitimes à cause de leur seul chemin/query
 * (remarques.md 2026-07-04). Si un jour le corpus inclut des chemins, cette
 * fonction doit changer dans le MÊME commit que le réentraînement.
 */
export function mlInputUrl(target: NormalizedTarget): string {
  return `https://${target.hostname}`;
}

export class MlLookalikeEngine implements Engine {
  readonly name = "ml-lookalike";
  readonly mayLeakData = false;
  readonly bypassableByAllowlist = true; // suspicion engine: user can silence it

  constructor(
    private readonly extractor: FeatureExtractor,
    private readonly classifier: Classifier,
    private readonly threshold: number,
  ) {}

  async analyze(target: NormalizedTarget): Promise<Signal[]> {
    // Never second-guess a known-legit brand domain — same guard as the
    // deterministic engine. Protects against model imperfection on the brands.
    if (isKnownLegitDomain(target.registrableDomain)) return [];

    // Host-only URL for the char-CNN backend (see mlInputUrl); LightGBM ignores it.
    const p = await this.classifier.predict(this.extractor.extract(target), mlInputUrl(target));
    if (p < this.threshold) return [];
    const severity = 0.4 + 0.5 * ((p - this.threshold) / (1 - this.threshold));
    return [
      {
        engine: this.name,
        kind: "ml.lookalike",
        severity,
        weight: 0.85,
        detail: `Le modèle estime ce domaine trompeur (p=${p.toFixed(2)})`,
      },
    ];
  }
}
