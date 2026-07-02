import type { Engine, NormalizedTarget, Signal } from "../types.js";
import {
  PROTECTED_BRANDS,
  isKnownLegitDomain,
  isSuspiciousToken,
  AFFIX_TOKENS,
  type Brand,
} from "../brands.js";
import { fold, punycodeToUnicode } from "../skeleton.js";
import { osaDistance } from "../distance.js";

const MIN_LEN = 4; // below this, edit-distance matches are too noisy

interface Match {
  severity: number;
  weight: number;
  kind: string;
  detail: string;
}

const NONE: Match = { severity: 0, weight: 0, kind: "", detail: "" };

/**
 * PHASE 1. Detects deceptive look-alike domains without any network call:
 *   - homoglyph / IDN squats   (pаypal, аррӏе)        -> high
 *   - visual / typo squats      (paypa1, rncrosoft, gogle) -> high
 *   - brand in an unrelated subdomain (paypal.com.evil.ru) -> high
 *   - combosquats               (secure-paypal, amazon-prize-winner, appleid-login) -> medium
 *   - bare brand mention        (apple-orchard-tours)  -> info only, not flagged
 *
 * It never flags a domain that *is* a known-legit brand domain, and it emits a
 * single strongest signal so the noisy-OR scorer isn't double-counted.
 */
export class LookalikeEngine implements Engine {
  readonly name = "lookalike";
  readonly mayLeakData = false;
  readonly bypassableByAllowlist = true; // suspicion engine: user can silence it

  async analyze(target: NormalizedTarget): Promise<Signal[]> {
    if (isKnownLegitDomain(target.registrableDomain)) return [];

    // Decode IDN *before* splitting, so punycode labels survive tokenization.
    const labelTokens = tokenize(punycodeToUnicode(target.registrableLabel));
    const subTokens = tokenize(punycodeToUnicode(target.subdomain));
    const hasSuspiciousSibling = [...labelTokens, ...subTokens].some(isSuspiciousToken);

    let best = NONE;
    const keep = (m: Match) => {
      if (m.severity > best.severity) best = m;
    };

    for (const brand of PROTECTED_BRANDS) {
      for (const t of subTokens) keep(matchSubdomainToken(t, brand, target.registrableDomain));
      for (const t of labelTokens) keep(matchLabelToken(t, brand, hasSuspiciousSibling));
    }

    if (best.severity === 0) return [];
    return [
      {
        engine: this.name,
        kind: best.kind,
        severity: best.severity,
        weight: best.weight,
        detail: best.detail,
      },
    ];
  }
}

function tokenize(decoded: string): string[] {
  return decoded.toLowerCase().split(/[-_.]+/).filter(Boolean);
}

/** Is `folded` a homoglyph/typo of the brand (and not the brand verbatim)? */
function isNearMiss(folded: string, raw: string, brand: Brand): boolean {
  if (raw === brand.keyword) return false;
  if (folded === brand.skeleton) return true; // homoglyph / visual substitution
  if (
    brand.skeleton.length >= MIN_LEN &&
    folded.length >= MIN_LEN &&
    osaDistance(folded, brand.skeleton, 1) <= 1
  ) {
    return true; // single typo / transposition
  }
  return false;
}

function matchSubdomainToken(token: string, brand: Brand, registrable: string): Match {
  const f = fold(token);
  if (token === brand.keyword || isNearMiss(f, token, brand)) {
    return {
      severity: 0.9,
      weight: 0.85,
      kind: "lookalike.subdomain_brand",
      detail: `La marque « ${brand.keyword} » apparaît dans le sous-domaine d'un domaine non lié (${registrable})`,
    };
  }
  return NONE;
}

function matchLabelToken(token: string, brand: Brand, hasSuspiciousSibling: boolean): Match {
  const f = fold(token);

  if (isNearMiss(f, token, brand)) {
    const kind = f === brand.skeleton ? "lookalike.homoglyph" : "lookalike.typosquat";
    return {
      severity: 0.9,
      weight: 0.85,
      kind,
      detail: `« ${token} » imite la marque « ${brand.keyword} » (substitution visuelle ou faute de frappe)`,
    };
  }

  if (token === brand.keyword) {
    if (hasSuspiciousSibling) {
      return {
        severity: 0.7,
        weight: 0.8,
        kind: "lookalike.combosquat",
        detail: `Le domaine combine la marque « ${brand.keyword} » avec un terme de phishing (login, secure, prize…)`,
      };
    }
    return {
      severity: 0.15,
      weight: 0.5,
      kind: "lookalike.brand_mention",
      detail: `Le domaine mentionne « ${brand.keyword} » (probablement fortuit)`,
    };
  }

  // brand glued as a prefix to a known affix, e.g. "appleid", "paypalsecure"
  if (f.startsWith(brand.skeleton) && f.length > brand.skeleton.length) {
    const leftover = f.slice(brand.skeleton.length);
    if (AFFIX_TOKENS.has(leftover)) {
      return {
        severity: 0.7,
        weight: 0.8,
        kind: "lookalike.combosquat",
        detail: `« ${token} » accole la marque « ${brand.keyword} » au terme « ${leftover} »`,
      };
    }
  }

  return NONE;
}
