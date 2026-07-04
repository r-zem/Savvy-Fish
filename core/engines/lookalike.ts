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

// Subdomain tokens that imitate a TLD right after a brand ("paypal.com.evil.ru"):
// faking a full FQDN in the subdomain is deliberate deception — no legitimate
// subdomain naming scheme does that.
const PSEUDO_TLDS = new Set(["com", "net", "org", "edu", "gov", "de", "cn", "uk", "ru", "nl", "fr", "br",
 "au", "it", "pl", "in", "es", "ca", "jp", "ch", "se", "eu", "us", "info",
 "biz", "io", "co", "me", "tv", "dev", "app", "xyz", "online", "site", "top"]);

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
 *   - brand in an unrelated subdomain: silent on a popular registrable with no
 *     other cue (apple.stackexchange.com); high on an unknown registrable with
 *     a deception cue (paypal.com.evil.ru); caution in between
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

  /**
   * @param popularDomains registrable domains of established sites (Tranco
   * top-N). Only the owner of a registrable can create subdomains under it, so
   * a brand word in a subdomain of a popular site is benign. Without the list,
   * every registrable counts as unknown (subdomain-brand hits cap at caution).
   */
  constructor(private readonly popularDomains: ReadonlySet<string> = new Set()) {}

  async analyze(target: NormalizedTarget): Promise<Signal[]> {
    if (isKnownLegitDomain(target.registrableDomain)) return [];

    // Decode IDN *before* splitting, so punycode labels survive tokenization.
    const labelTokens = tokenize(punycodeToUnicode(target.registrableLabel));
    const subTokens = tokenize(punycodeToUnicode(target.subdomain));
    const hasSuspiciousSibling = [...labelTokens, ...subTokens].some(isSuspiciousToken);
    const popularRegistrable = this.popularDomains.has(target.registrableDomain);

    let best = NONE;
    const keep = (m: Match) => {
      if (m.severity > best.severity) best = m;
    };

    for (const brand of PROTECTED_BRANDS) {
      for (let i = 0; i < subTokens.length; i++) {
        keep(
          matchSubdomainToken(subTokens, i, brand, target.registrableDomain, {
            hasSuspiciousSibling,
            popularRegistrable,
          }),
        );
      }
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

/**
 * A brand in the subdomain of an unrelated registrable. A single match used to
 * score 0.9×0.85 = 0.765 ≥ block on its own, which blocked legitimate
 * community sites (apple.stackexchange.com). Tier matrix:
 *
 *                       | deception cue      | no cue
 *   popular registrable | caution            | info (silent)
 *   unknown registrable | block-level        | caution
 *
 * (cue = suspicious sibling token or faked FQDN; caution combines to block
 * when another engine corroborates, via noisy-OR.)
 */
function matchSubdomainToken(
  tokens: string[],
  i: number,
  brand: Brand,
  registrable: string,
  ctx: { hasSuspiciousSibling: boolean; popularRegistrable: boolean },
): Match {
  const token = tokens[i]!;
  const f = fold(token);
  if (token !== brand.keyword && !isNearMiss(f, token, brand)) return NONE;

  // A TLD-like token right after the brand fakes a full FQDN
  // ("paypal.com.evil.ru") — as damning as a suspicious sibling.
  const fakesFqdn = i + 1 < tokens.length && PSEUDO_TLDS.has(tokens[i + 1]!);
  const deceptionCue = ctx.hasSuspiciousSibling || fakesFqdn;

  // Only the registrable's owner can create subdomains under it, so on an
  // established site a brand word is benign (apple.stackexchange.com) — and
  // even with a deception cue it caps at caution: measured phishing abuses
  // popular subdomain hosts that escape the PSL (weeblysite.com…), so the cue
  // keeps a banner + ML corroboration alive there. PSL-listed hosts (blogspot,
  // webflow.io…) must be excluded from the popular list at build time.
  if (ctx.popularRegistrable && !deceptionCue) {
    return {
      severity: 0.15,
      weight: 0.5,
      kind: "lookalike.brand_mention",
      detail: `Le sous-domaine mentionne « ${brand.keyword} » sur un site établi (${registrable}) — probablement fortuit`,
    };
  }

  if (deceptionCue && !ctx.popularRegistrable) {
    return {
      severity: 0.9,
      weight: 0.85,
      kind: "lookalike.subdomain_brand",
      detail: `La marque « ${brand.keyword} » apparaît dans le sous-domaine d'un domaine non lié (${registrable})`,
    };
  }

  // 0.6 × 0.8 = 0.48: caution alone, opens the privacy gate (≥ 0.35), and
  // combines past the block threshold if the ML engine corroborates.
  return {
    severity: 0.6,
    weight: 0.8,
    kind: "lookalike.subdomain_brand",
    detail: `La marque « ${brand.keyword} » apparaît dans le sous-domaine d'un domaine non lié (${registrable})`,
  };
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
