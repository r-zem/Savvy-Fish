import type { Signal, Verdict, VerdictLevel, ScoreConfig } from "./types.js";

export const DEFAULT_CONFIG: ScoreConfig = {
  // CALIBRATION CURSOR (Phase 5.3). `cautionThreshold` is what triggers the
  // non-blocking caution banner: score in [caution, block) -> "caution". It is a
  // tunable knob like the ML threshold — the single source of truth, no hardcoded
  // copy anywhere else (the banner reads verdict.level, never re-derives it).
  // Raise it if the banner shows too often in real use (alert fatigue); lower it
  // to catch more borderline sites at the cost of more banners.
  cautionThreshold: 0.4,
  blockThreshold: 0.75,
  gateThreshold: 0.35,
};

/**
 * Noisy-OR combination: each signal is treated as an independent piece of
 * evidence, so multiple weak signals accumulate without any single one
 * needing to be conclusive. Returns aggregate risk in 0..1.
 */
export function combine(signals: Signal[]): number {
  let safe = 1;
  for (const s of signals) {
    const contribution = clamp01(s.severity) * clamp01(s.weight);
    safe *= 1 - contribution;
  }
  return 1 - safe;
}

export function decide(
  url: string,
  signals: Signal[],
  cfg: ScoreConfig = DEFAULT_CONFIG,
): Verdict {
  const score = combine(signals);
  const level: VerdictLevel =
    score >= cfg.blockThreshold
      ? "block"
      : score >= cfg.cautionThreshold
        ? "caution"
        : "ok";
  return {
    url,
    level,
    score,
    signals,
    leaked: signals.some((s) => s.leaked === true),
  };
}

/**
 * Ré-évalue un verdict déjà rendu avec des signaux arrivés APRÈS coup (les
 * signaux DOM post-chargement — cf. core/engines/dom-signals.ts). Le noisy-OR
 * étant monotone, ajouter des signaux ne peut que faire MONTER le score : un
 * verdict existant n'est jamais dégradé. Les marqueurs hors-scoring
 * (userAllowlisted) sont préservés.
 */
export function corroborate(
  verdict: Verdict,
  extra: Signal[],
  cfg: ScoreConfig = DEFAULT_CONFIG,
): Verdict {
  if (extra.length === 0) return verdict;
  const updated = decide(verdict.url, [...verdict.signals, ...extra], cfg);
  if (verdict.userAllowlisted) updated.userAllowlisted = true;
  return updated;
}

function clamp01(x: number): number {
  if (Number.isNaN(x)) return 0;
  return Math.max(0, Math.min(1, x));
}
