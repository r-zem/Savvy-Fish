import type { Signal, Verdict } from "../../core/types.js";
import { normalize } from "../../core/normalize.js";

// Glue that turns a `block` Verdict into the parameters the interstitial page
// (ui/warning.html) renders. This is the TESTABLE, typechecked half of step 5.2:
// picking the signal to explain and mapping it to plain language lives here (unit
// tested), so ui/warning.js stays a dumb renderer of already-human strings and
// can remain outside the typecheck. Everything is local: the params travel in the
// warning page's query string, nothing goes to the network.
//
// The background/service worker, on a `block` verdict, redirects the tab to
//   buildWarningUrl(runtime.getURL("ui/warning.html"), verdict)
// and handles the messages the page posts back (see ui/warning.js / platform READMEs).

/** The fields ui/warning.html reads from its query string. */
export interface WarningParams {
  /** The blocked URL (shown as TEXT, never as a clickable link). */
  url: string;
  /** Registrable domain (eTLD+1) — what "add to trust list" would allowlist. */
  domain: string;
  /** High-level, jargon-free reason headline. */
  reason: string;
  /** The dominant signal's own detail string, shown as a secondary line. */
  detail: string;
  /** Engine that produced the dominant signal (for a small provenance note). */
  engine: string;
  /** True when the user had allowlisted this domain yet the blocklist still hit. */
  allowlisted: boolean;
}

/**
 * The signal the interstitial should explain: the strongest real piece of
 * evidence. Zero-severity bookkeeping markers (cert.lookup, blocklist.kanon_query)
 * are never the reason we blocked, so they are ignored.
 */
export function pickPrimarySignal(signals: Signal[]): Signal | undefined {
  let best: Signal | undefined;
  let bestScore = 0;
  for (const s of signals) {
    const score = s.severity * s.weight;
    if (score <= 0) continue;
    if (score > bestScore) {
      bestScore = score;
      best = s;
    }
  }
  return best;
}

/**
 * Map a signal to a short, jargon-free headline for a general audience. Falls
 * back to the signal's own (already French, already readable) `detail` for any
 * kind we haven't given a bespoke line — so a new engine degrades gracefully.
 */
export function reasonText(signal: Signal | undefined): string {
  if (!signal) return "Ce site présente des caractéristiques d'hameçonnage.";
  switch (signal.kind) {
    case "blocklist.feed_match":
      return "Ce site figure dans une base de sites d'hameçonnage / malveillants connus.";
    case "lookalike.homoglyph":
    case "lookalike.typosquat":
      return "L'adresse imite une marque connue (caractères trompeurs ou faute de frappe).";
    case "lookalike.subdomain_brand":
      return "Une marque connue est utilisée dans le sous-domaine d'un site qui ne lui appartient pas.";
    case "lookalike.combosquat":
      return "L'adresse associe une marque connue à un terme typique d'hameçonnage (login, secure…).";
    case "ml.lookalike":
      return "Notre analyse automatique juge cette adresse trompeuse.";
    case "cert.domain_mismatch":
    case "cert.untrusted_issuer":
      return "Le certificat de sécurité du site est incohérent ou non fiable.";
    default:
      if (signal.engine === "cert") return "Le certificat de sécurité du site présente des anomalies.";
      return signal.detail || "Ce site présente des caractéristiques d'hameçonnage.";
  }
}

/** Build the WarningParams object from a blocking verdict. */
export function warningParams(verdict: Verdict): WarningParams {
  const primary = pickPrimarySignal(verdict.signals);
  return {
    url: verdict.url,
    domain: normalize(verdict.url).registrableDomain,
    reason: reasonText(primary),
    detail: primary?.detail ?? "",
    engine: primary?.engine ?? "",
    allowlisted: verdict.userAllowlisted === true,
  };
}

/**
 * The full redirect URL: `baseUrl` is `runtime.getURL("ui/warning.html")`. All
 * data rides in the query string — local only, nothing leaves the device.
 */
export function buildWarningUrl(baseUrl: string, verdict: Verdict): string {
  const p = warningParams(verdict);
  const q = new URLSearchParams({
    url: p.url,
    domain: p.domain,
    reason: p.reason,
    detail: p.detail,
    engine: p.engine,
    allowlisted: p.allowlisted ? "1" : "0",
  });
  return `${baseUrl}?${q.toString()}`;
}
