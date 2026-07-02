// Feature extraction for the ML lookalike model. Computed ONLY here, in TS, so
// the exact same code produces the training CSV and runs at inference — there
// is no second implementation to drift out of sync.
//
// A FeatureExtractor is constructed with "assets" (currently a character-bigram
// model of legitimate domains, used for a naturalness score). The training tool
// builds the assets from the legit corpus and persists them; the engine loads
// the same assets. FEATURE_NAMES fixes the column order for both sides.

import type { NormalizedTarget } from "../types.js";
import { fold, punycodeToUnicode } from "../skeleton.js";
import { osaDistance } from "../distance.js";
import {
  PROTECTED_BRANDS,
  AFFIX_TOKENS,
  LURE_TOKENS,
  type Brand,
} from "../brands.js";

export const FEATURE_NAMES = [
  "len_label",
  "num_tokens",
  "num_hyphens",
  "num_digits",
  "digit_ratio",
  "entropy",
  "vowel_ratio",
  "max_consonant_run",
  "is_idn",
  "subdomain_depth",
  "min_brand_distance",
  "min_brand_distance_norm",
  "skeleton_match",
  "brand_substring",
  "brand_in_subdomain",
  "has_affix",
  "has_lure",
  "bigram_loglik",
  "risky_tld",
] as const;

// TLDs disproportionnellement utilisés dans le phishing (coûts faibles, peu de vérif).
const RISKY_TLDS = new Set([
  "top", "xyz", "tk", "cf", "gq", "ml", "ga", "icu", "online", "live",
  "click", "link", "info", "shop", "site", "store", "club", "work", "space",
  "ltd", "monster", "buzz", "fun", "pw", "rest", "cyou", "cfd",
]);

export interface FeatureAssets {
  /** bigram -> count, built from legit domain labels. */
  bigrams: Record<string, number>;
  bigramTotal: number;
  vocabSize: number;
}

const DIST_CAP = 4;

export class FeatureExtractor {
  constructor(private readonly assets: FeatureAssets) {}

  extract(target: NormalizedTarget): number[] {
    const label = punycodeToUnicode(target.registrableLabel).toLowerCase();
    const decodedSub = punycodeToUnicode(target.subdomain).toLowerCase();
    const labelTokens = tokenize(label);
    const subTokens = tokenize(decodedSub);
    const alnum = label.replace(/[^a-z0-9]/g, "");

    const digits = (alnum.match(/[0-9]/g) ?? []).length;
    const { minDist, minDistNorm, skeletonMatch, brandSubstring } =
      brandFeatures(labelTokens);
    const brandInSub = subTokens.some((t) =>
      PROTECTED_BRANDS.some((b) => t === b.keyword || fold(t) === b.skeleton),
    );
    const riskyTld = RISKY_TLDS.has(target.publicSuffix) ? 1 : 0;

    return [
      label.length,
      labelTokens.length,
      (label.match(/-/g) ?? []).length,
      digits,
      ratio(digits, alnum.length),
      entropy(alnum),
      ratio((alnum.match(/[aeiou]/g) ?? []).length, alnum.length),
      maxConsonantRun(alnum),
      target.isPunycode ? 1 : 0,
      decodedSub ? decodedSub.split(".").length : 0,
      minDist,
      minDistNorm,
      skeletonMatch ? 1 : 0,
      brandSubstring ? 1 : 0,
      brandInSub ? 1 : 0,
      [...labelTokens, ...subTokens].some((t) => AFFIX_TOKENS.has(t)) ? 1 : 0,
      [...labelTokens, ...subTokens].some((t) => LURE_TOKENS.has(t)) ? 1 : 0,
      this.bigramLoglik(alnum),
      riskyTld,
    ];
  }

  private bigramLoglik(s: string): number {
    if (s.length < 2) return 0;
    const { bigrams, bigramTotal, vocabSize } = this.assets;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < s.length - 1; i++) {
      const bg = s.slice(i, i + 2);
      const count = bigrams[bg] ?? 0;
      // add-1 smoothed probability
      sum += Math.log((count + 1) / (bigramTotal + vocabSize));
      n++;
    }
    return n ? sum / n : 0;
  }
}

function tokenize(decoded: string): string[] {
  return decoded.split(/[-_.]+/).filter(Boolean);
}

function ratio(a: number, b: number): number {
  return b === 0 ? 0 : a / b;
}

function entropy(s: string): number {
  if (!s) return 0;
  const freq: Record<string, number> = {};
  for (const ch of s) freq[ch] = (freq[ch] ?? 0) + 1;
  let h = 0;
  for (const k in freq) {
    const p = freq[k]! / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function maxConsonantRun(s: string): number {
  let max = 0;
  let cur = 0;
  for (const ch of s) {
    if (/[bcdfghjklmnpqrstvwxyz]/.test(ch)) {
      cur++;
      if (cur > max) max = cur;
    } else cur = 0;
  }
  return max;
}

function brandFeatures(tokens: string[]): {
  minDist: number;
  minDistNorm: number;
  skeletonMatch: boolean;
  brandSubstring: boolean;
} {
  let minDist = DIST_CAP + 1;
  let minDistNorm = 1;
  let skeletonMatch = false;
  let brandSubstring = false;

  for (const t of tokens) {
    const f = fold(t);
    for (const brand of PROTECTED_BRANDS) {
      if (f === brand.skeleton && t !== brand.keyword) skeletonMatch = true;
      if (f.includes(brand.skeleton) && f !== brand.skeleton) brandSubstring = true;
      const d = osaDistance(f, brand.skeleton, DIST_CAP);
      if (d < minDist) {
        minDist = d;
        minDistNorm = d / Math.max(brand.skeleton.length, 1);
      }
    }
  }
  return { minDist, minDistNorm, skeletonMatch, brandSubstring };
}

export type { Brand };
