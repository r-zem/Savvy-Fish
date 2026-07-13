import type { Engine, NormalizedTarget, Severity, Signal } from "../types.js";
import type { Classifier } from "../ml/tree-model.js";
import { FeatureExtractor } from "../lookalike/features.js";
import { isKnownLegitDomain } from "../brands.js";

/**
 * PHASE 4. Runs the trained model on the visited domain's features and emits a
 * probabilistic signal. Local, so mayLeakData = false.
 *
 * It complements the deterministic lookalike engine: that one catches the clear
 * cases with near-zero false positives, while the model is meant to extend
 * recall to the fuzzier squats (edit distance 2+, odd-looking domains). The
 * signal mostly corroborates other engines (noisy-OR), but at saturation
 * (p ≈ 1 ⇒ severity 0.9 × weight 0.85 = 0.765 > block 0.75) the model CAN
 * block alone — assumed behavior for the DEFAULT mode: capping it to "caution"
 * was evaluated and rejected as the default (P2, 2026-07-05) but is exactly
 * what the low/Réduite protection mode opts into (2026-07-08, see
 * LOW_MODE_SEVERITY_CAP below).
 */
/**
 * Forme d'entrée ML — host seul, EXACTEMENT la forme du corpus d'entraînement.
 * `ingest-corpus.ts` produit du `https://<hostname>` nu (pas de chemin, pas de
 * query, pas de slash final) : le modèle n'a donc JAMAIS appris ce qui suit le
 * host. Lui passer `rawUrl` complet est hors-distribution — mesuré : sorties
 * saturées p≈1 sur des URLs légitimes à cause de leur seul chemin/query
 * (mesuré 2026-07-04 ; cf. CLAUDE.md « Entrée ML = host seul »). Si un jour le
 * corpus inclut des chemins, cette fonction doit changer dans le MÊME commit
 * que le réentraînement.
 */
export function mlInputUrl(target: NormalizedTarget): string {
  return `https://${target.hostname}`;
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/**
 * Mode low (protection Réduite) : plafond de sévérité du ML — 0.8 × weight 0.85
 * = 0.68 < block 0.75, donc le ML SEUL ne produit plus que caution ; le rouge
 * exige le déterministe, la blocklist, ou une corroboration (noisy-OR). C'est la
 * mécanique P2 (écartée comme DÉFAUT le 2026-07-05, adoptée comme option du mode
 * Réduite le 2026-07-08) : les FP rouges réels sont des sorties SATURÉES
 * (p ≥ 0.999 par construction de la sigmoïde) — monter le seuil ne les retire
 * pas, seul le cap le fait. Ce cap DÉFINIT le mode à lui seul : le seuil low
 * écrit par evaluate.py = celui de medium (une hausse au-delà de 0.99 sacrifiait
 * ~32 vrais positifs par FP évité, mesuré 2026-07-08 — cf. CLAUDE.md).
 */
const LOW_MODE_SEVERITY_CAP = 0.8;

export class MlLookalikeEngine implements Engine {
  readonly name = "ml-lookalike";
  readonly mayLeakData = false;
  readonly bypassableByAllowlist = true; // suspicion engine: user can silence it

  /** Mode courant (réglage popup). "medium" = le défaut calibré : sans appel à
   *  setSeverity, le moteur se comporte exactement comme avant la feature. */
  private severity: Severity = "medium";

  constructor(
    private readonly extractor: FeatureExtractor,
    private readonly classifier: Classifier,
    private readonly threshold: number,
    /** P1..P99 du logit sur les phishing du banc (écrits par evaluate.py). */
    private readonly logitPercentiles?: number[],
    /** Seuils par mode (`thresholds` du méta, MÊME cycle de vie que `threshold` —
     *  jamais en dur). Mode absent de la table → repli sur `threshold`, la
     *  sévérité devient alors sans effet sur le seuil (dégradation douce). */
    private readonly severityThresholds?: Partial<Record<Severity, number>>,
  ) {}

  setSeverity(severity: Severity): void {
    this.severity = severity;
  }

  /** Seuil effectif du mode courant — la formule de sévérité se remet à
   *  l'échelle dessus (plus de signaux ET zone de block élargie en high). */
  private effectiveThreshold(): number {
    return this.severityThresholds?.[this.severity] ?? this.threshold;
  }

  async analyze(target: NormalizedTarget): Promise<Signal[]> {
    // Never second-guess a known-legit brand domain — same guard as the
    // deterministic engine. Protects against model imperfection on the brands.
    if (isKnownLegitDomain(target.registrableDomain)) return [];

    // Host-only URL for the char-CNN backend (see mlInputUrl); LightGBM ignores it.
    const features = this.extractor.extract(target);
    const url = mlInputUrl(target);
    // One inference: prefer the raw logit (p = sigmoid(logit)) so the detail can
    // rank the hit against the bench distribution; fall back to plain predict()
    // for backends that only output the probability (ONNX graphs).
    const logit = this.classifier.predictRaw
      ? await this.classifier.predictRaw(features, url)
      : undefined;
    const p = logit !== undefined ? sigmoid(logit) : await this.classifier.predict(features, url);
    const threshold = this.effectiveThreshold();
    if (p < threshold) return [];
    let severity = 0.4 + 0.5 * ((p - threshold) / (1 - threshold));
    if (this.severity === "low") severity = Math.min(severity, LOW_MODE_SEVERITY_CAP);
    // P4 : jamais la proba brute dans le detail — au-delà du seuil elle sature à
    // p≈1.00 par construction et ne dit rien de la justesse (cf. CLAUDE.md, P4).
    // On situe le logit dans la distribution des phishing du banc à la place,
    // avec un mot-niveau dérivé du percentile (formulation grand public).
    const pct = logit !== undefined ? this.percentileRank(logit) : undefined;
    const detail =
      pct !== undefined
        ? `Ressemblance avec les hameçonnages connus : ${pct > 90 ? "très forte" : pct >= 70 ? "forte" : "nette"} (plus marquée que ${pct} % des cas recensés)`
        : "Le modèle estime cette adresse trompeuse";
    return [
      {
        engine: this.name,
        kind: "ml.lookalike",
        severity,
        weight: 0.85,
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
