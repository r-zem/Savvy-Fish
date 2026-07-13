import type { Engine, Severity } from "../types.js";
import { BloomFilter } from "../bloom.js";
import type { CertSource } from "../cert/types.js";
import { NullCertSource } from "../cert/types.js";
import type { Classifier } from "../ml/tree-model.js";
import { FeatureExtractor } from "../lookalike/features.js";
import type { KanonDeps } from "../kanon/artifacts.js";
import { KAnonymityBlocklist } from "../kanon/blocklist-kanon.js";
import { LookalikeEngine } from "./lookalike.js";
import { UrlLureEngine } from "./url-lure.js";
import { MlLookalikeEngine } from "./ml-lookalike.js";
import { MlUrlLookalikeEngine } from "./ml-url.js";
import { BlocklistEngine } from "./blocklist.js";
import { KAnonBlocklistEngine } from "./blocklist-kanon.js";
import { CertEngine } from "./cert.js";
import { SeparatorSwapEngine } from "./separator-swap.js";

export type Platform = "chrome" | "firefox";

export interface EngineDeps {
  /** Bloom blocklist — bench/dev fallback only (~0.1-0.2 % FP). */
  blocklist?: BloomFilter;
  /**
   * k-anonymity blocklist — the PRODUCTION default. Takes precedence over
   * `blocklist`: exact confirmation means zero FP, which matters because a
   * blocklist FP is unsilenceable by design (the allowlist never exempts the
   * blocklist). Build from the artifacts via `core/kanon/artifacts.ts`.
   */
  kanon?: KanonDeps;
  certSource?: CertSource;
  /** Phase 4: feature extractor + trained classifier for the ML engine.
   *  `logitPercentiles` (P1..P99 du logit sur les phishing du banc, écrits par
   *  evaluate.py dans le méta) alimente le detail UI — optionnel, dégradation
   *  douce en phrase sans chiffre. */
  ml?: {
    extractor: FeatureExtractor;
    classifier: Classifier;
    threshold: number;
    logitPercentiles?: number[];
    /** Seuils par mode de sévérité (`thresholds` du méta, écrits par
     *  evaluate.py). Absent → la sévérité ne déplace pas le seuil ML. */
    thresholds?: Partial<Record<Severity, number>>;
  };
  /** CNN URL (tâche 8) : second modèle, moteur CORROBORATIF à poids réduit
   *  (jamais rouge seul — cf. ml-url.ts). Artefacts cnn_url_* ; MÊME extracteur
   *  de features que `ml` (assets partagés). Optionnel : absent → flux identique
   *  à avant (dégradation douce, comme `ml`). */
  mlUrl?: {
    extractor: FeatureExtractor;
    classifier: Classifier;
    threshold: number;
    logitPercentiles?: number[];
    thresholds?: Partial<Record<Severity, number>>;
  };
  /** Popular registrables (Tranco top-N): demotes subdomain-brand hits to info. */
  popularDomains?: Set<string>;
  /** Registrable domains de la liste blanche Tranco, pour le moteur separator-swap. */
  legitDomains?: Set<string>;
}

/**
 * Builds the engine set for a platform. Data sources / models are injected so
 * the same engines run identically in the eval bench and in each browser.
 */
export function buildEngines(platform: Platform, deps: EngineDeps = {}): Engine[] {
  const engines: Engine[] = [new LookalikeEngine(deps.popularDomains)]; // Phase 1
  engines.push(new UrlLureEngine()); // Leurres d'URL déterministes (aucune dépendance)
  if (deps.ml) {
    engines.push(
      new MlLookalikeEngine(
        deps.ml.extractor,
        deps.ml.classifier,
        deps.ml.threshold,
        deps.ml.logitPercentiles,
        deps.ml.thresholds,
      ),
    ); // Phase 4
  }
  if (deps.mlUrl) {
    engines.push(
      new MlUrlLookalikeEngine(
        deps.mlUrl.extractor,
        deps.mlUrl.classifier,
        deps.mlUrl.threshold,
        deps.mlUrl.logitPercentiles,
        deps.mlUrl.thresholds,
      ),
    ); // Tâche 8 — CNN URL corroboratif
  }
  // SeparatorSwapEngine désactivé : rappel 0 % sur PhishTank (corpus inadapté).
  // Réactiver quand un corpus université/hôpital sera disponible.
  // if (deps.legitDomains) {
  //   engines.push(new SeparatorSwapEngine(deps.legitDomains)); // Phase 2b
  // }
  if (deps.kanon) {
    engines.push(
      new KAnonBlocklistEngine(
        new KAnonymityBlocklist(deps.kanon.prefixes, deps.kanon.confirmer, deps.kanon.prefixBytes),
        deps.kanon.confirmer.mayLeakData,
      ),
    ); // Phase 2 — production default (0 FP)
  } else {
    engines.push(new BlocklistEngine(deps.blocklist ?? new BloomFilter(64, 1))); // Phase 2 — bench/dev
  }
  engines.push(new CertEngine(deps.certSource ?? NullCertSource)); // Phase 3 (gated)
  return engines;
}

export { LookalikeEngine, UrlLureEngine, MlLookalikeEngine, MlUrlLookalikeEngine, BlocklistEngine, KAnonBlocklistEngine, CertEngine, SeparatorSwapEngine };
