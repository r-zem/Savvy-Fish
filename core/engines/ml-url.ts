import type { Engine, NormalizedTarget, Severity, Signal } from "../types.js";
import type { Classifier } from "../ml/tree-model.js";
import { FeatureExtractor } from "../lookalike/features.js";
import { isKnownLegitDomain } from "../brands.js";

/**
 * CNN URL (tâche 8) — second modèle ML, moteur CORROBORATIF à poids réduit à
 * côté du CNN domaines (`ml-lookalike.ts`, qui reste le défaut et garde son
 * contrat host-only). Celui-ci lit l'URL COMPLÈTE (chemins de kits de phishing,
 * tokens de query) : sa valeur = les sites compromis impopulaires, où le domaine
 * ne dit rien — complément de la blocklist path-level. Local, mayLeakData=false.
 *
 * JAMAIS ROUGE SEUL, par construction : sévérité ∈ [0.4, 0.9] × weight 0.8 →
 * contribution max 0.72 < block 0.75 dans TOUS les modes. Seul, il produit au
 * mieux une bannière caution ; le rouge exige une corroboration (noisy-OR avec
 * le déterministe, le CNN domaines ou la blocklist). C'est le contrat acté du
 * moteur (CLAUDE.md tâche 8) — pas un mode, une propriété structurelle.
 */

/**
 * Contrat d'entrée (P1 s'applique PAR modèle, MESURÉ par le garde-fou A/B de
 * run-url-train.sh) : l'URL de NAVIGATION telle quelle — jamais un host nu
 * reconstruit façon `"https://" + hostname` : la forme SANS slash est un
 * artefact de feed (192 870 phishing vs 12 légit au corpus 2026-07 — les feeds
 * tronquent le `/` racine) et le modèle y met p≈1 sur 99,3 % des hôtes
 * légitimes. Si la forme du corpus change, cette garde change dans le MÊME
 * commit que le réentraînement.
 *
 * GARDE DE FORME : le moteur ne tourne que si l'URL porte un chemin non trivial
 * ou une query. La racine (`https://host/`) est son angle mort mesuré (0 exemple
 * phishing de cette forme au corpus ; 0/20 000 hôtes légitimes au-dessus du
 * seuil) : y répondre est le travail du CNN domaines et de la blocklist. Bonus :
 * pas de seconde inférence CNN (~35 ms) sur les homepages.
 */
export function mlUrlInput(target: NormalizedTarget): string | null {
  let u: URL;
  try {
    u = new URL(target.rawUrl);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.pathname.length <= 1 && u.search.length === 0) return null; // racine nue
  return target.rawUrl;
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Poids réduit du signal : 0.9 (sévérité max) × 0.8 = 0.72 < block 0.75. */
const ML_URL_WEIGHT = 0.8;

export class MlUrlLookalikeEngine implements Engine {
  readonly name = "ml-url-lookalike";
  readonly mayLeakData = false;
  readonly bypassableByAllowlist = true; // suspicion engine: user can silence it

  /** Mode courant (réglage popup) — mêmes seuils par mode que le ML domaines,
   *  lus de SA méta (cnn_url_meta.json). Pas de cap spécifique au mode low : le
   *  moteur est structurellement sous le seuil de block, dans tous les modes. */
  private severity: Severity = "medium";

  constructor(
    private readonly extractor: FeatureExtractor,
    private readonly classifier: Classifier,
    private readonly threshold: number,
    /** P1..P99 du logit sur les phishing du banc URL (evaluate.py, cnn_url_meta). */
    private readonly logitPercentiles?: number[],
    /** Seuils par mode (`thresholds` de cnn_url_meta — jamais en dur). */
    private readonly severityThresholds?: Partial<Record<Severity, number>>,
  ) {}

  setSeverity(severity: Severity): void {
    this.severity = severity;
  }

  private effectiveThreshold(): number {
    return this.severityThresholds?.[this.severity] ?? this.threshold;
  }

  async analyze(target: NormalizedTarget): Promise<Signal[]> {
    // Same guard as the other suspicion engines: never second-guess a
    // known-legit brand domain (its deep URLs are the path-level blocklist's job).
    if (isKnownLegitDomain(target.registrableDomain)) return [];

    const url = mlUrlInput(target);
    if (url === null) return [];

    const features = this.extractor.extract(target);
    const logit = this.classifier.predictRaw
      ? await this.classifier.predictRaw(features, url)
      : undefined;
    const p = logit !== undefined ? sigmoid(logit) : await this.classifier.predict(features, url);
    const threshold = this.effectiveThreshold();
    if (p < threshold) return [];
    const severity = 0.4 + 0.5 * ((p - threshold) / (1 - threshold));
    // P4 : jamais la proba brute — percentile du logit dans la distribution des
    // phishing du banc URL (cnn_url_meta.json), même mécanique que le ML domaines.
    // Même formulation que lui : l'UI (i18n) la traduit déjà.
    const pct = logit !== undefined ? this.percentileRank(logit) : undefined;
    const detail =
      pct !== undefined
        ? `Ressemblance avec les hameçonnages connus : ${pct > 90 ? "très forte" : pct >= 70 ? "forte" : "nette"} (plus marquée que ${pct} % des cas recensés)`
        : "Le modèle estime cette adresse trompeuse";
    return [
      {
        engine: this.name,
        kind: "ml.url",
        severity,
        weight: ML_URL_WEIGHT,
        detail,
        debug: { p, ...(logit !== undefined ? { logit } : {}), ...(pct !== undefined ? { percentile: pct } : {}) },
      },
    ];
  }

  /** Rang percentile (1..99) du logit dans la table du banc, undefined sans table. */
  private percentileRank(logit: number): number | undefined {
    const q = this.logitPercentiles;
    if (!q || q.length === 0) return undefined;
    let rank = 0;
    for (let i = 0; i < q.length; i++) {
      if (logit >= q[i]!) rank = i + 1;
      else break;
    }
    return Math.max(1, Math.min(99, rank));
  }
}
