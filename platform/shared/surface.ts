import type { Verdict, VerdictLevel } from "../../core/types.js";
import { normalize } from "../../core/normalize.js";
import { pickPrimarySignal, reasonText } from "./warning.js";

// Shared, testable glue for the non-blocking Phase 5.3 surfaces (caution banner,
// popup, toolbar badge). Like warning.ts, it CONSUMES a Verdict — the decision
// (level, signals) already happened in core/. The dumb renderers (ui/banner.js,
// ui/popup.js) only display what this produces. Nothing here touches the network.

export interface BadgeSpec {
  /** Single-char badge text (empty shows no badge). */
  text: string;
  /** Background colour for chrome.action / browser.action. */
  color: string;
  /** Tooltip / title text. */
  title: string;
}

// Toolbar pill per verdict: green ok / orange caution / red block.
const BADGES: Record<VerdictLevel, BadgeSpec> = {
  ok: { text: "✓", color: "#16a34a", title: "Savvy Fish : aucun signe suspect" },
  caution: { text: "!", color: "#f59e0b", title: "Savvy Fish : signes suspects, prudence" },
  block: { text: "✕", color: "#dc2626", title: "Savvy Fish : site dangereux" },
};

export function badgeForVerdict(level: VerdictLevel): BadgeSpec {
  return BADGES[level];
}

/**
 * Short, human, jargon-free reason for the tab's dominant signal (banner + popup).
 * Empty when there is no real signal (a clean `ok` page needs no reason — the
 * popup already shows "aucun signe suspect"), so we never show phishing wording
 * on a site we consider fine.
 */
export function verdictReason(verdict: Verdict): string {
  const primary = pickPrimarySignal(verdict.signals);
  return primary ? reasonText(primary) : "";
}

/**
 * The state the banner / popup read (query string in demos, runtime message in
 * the real extension). `allowlisted` is passed in because it lives on the
 * platform side (UserAllowlist), not on the Verdict — except when a blocklist hit
 * overrode the allowlist, which the Verdict does record.
 */
export function surfaceQuery(verdict: Verdict, allowlisted = false): string {
  return new URLSearchParams({
    level: verdict.level,
    reason: verdictReason(verdict),
    domain: normalize(verdict.url).registrableDomain,
    allowlisted: allowlisted || verdict.userAllowlisted === true ? "1" : "0",
  }).toString();
}
