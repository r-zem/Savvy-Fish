import type { Engine } from "../types.js";
import { BloomFilter } from "../bloom.js";
import type { CertSource } from "../cert/types.js";
import { NullCertSource } from "../cert/types.js";
import type { Classifier } from "../ml/tree-model.js";
import { FeatureExtractor } from "../lookalike/features.js";
import { LookalikeEngine } from "./lookalike.js";
import { MlLookalikeEngine } from "./ml-lookalike.js";
import { BlocklistEngine } from "./blocklist.js";
import { CertEngine } from "./cert.js";
import { SeparatorSwapEngine } from "./separator-swap.js";

export type Platform = "chrome" | "firefox";

export interface EngineDeps {
  blocklist?: BloomFilter;
  certSource?: CertSource;
  /** Phase 4: feature extractor + trained classifier for the ML engine. */
  ml?: { extractor: FeatureExtractor; classifier: Classifier; threshold: number };
  /** Registrable domains de la liste blanche Tranco, pour le moteur separator-swap. */
  legitDomains?: Set<string>;
}

/**
 * Builds the engine set for a platform. Data sources / models are injected so
 * the same engines run identically in the eval bench and in each browser.
 */
export function buildEngines(platform: Platform, deps: EngineDeps = {}): Engine[] {
  const engines: Engine[] = [new LookalikeEngine()]; // Phase 1
  if (deps.ml) {
    engines.push(new MlLookalikeEngine(deps.ml.extractor, deps.ml.classifier, deps.ml.threshold)); // Phase 4
  }
  // SeparatorSwapEngine désactivé : rappel 0 % sur PhishTank (corpus inadapté).
  // Réactiver quand un corpus université/hôpital sera disponible.
  // if (deps.legitDomains) {
  //   engines.push(new SeparatorSwapEngine(deps.legitDomains)); // Phase 2b
  // }
  engines.push(new BlocklistEngine(deps.blocklist ?? new BloomFilter(64, 1))); // Phase 2
  engines.push(new CertEngine(deps.certSource ?? NullCertSource)); // Phase 3 (gated)
  return engines;
}

export { LookalikeEngine, MlLookalikeEngine, BlocklistEngine, CertEngine, SeparatorSwapEngine };
