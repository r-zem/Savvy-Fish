// Core contracts shared by every engine and by both browser platforms.
// This file is intentionally tiny and dependency-free: it is the seam that
// keeps `core/` agnostic from Chrome/Firefox specifics.

export type VerdictLevel = "ok" | "caution" | "block";

/**
 * User-chosen protection level (popup setting `phishguard.severity`, décision
 * 2026-07-08). Storage values map to the UI labels: low = Réduite (fewer FP,
 * less recall), medium = Modérée (the calibrated default — MUST stay behaviorally
 * identical to "no severity chosen"), high = Renforcée (more recall, more FP,
 * the user accepts a bigger allowlist). Only the SUSPICION side moves: certainty
 * engines (blocklist), the privacy gate and the P3 fast path ignore severity.
 */
export type Severity = "low" | "medium" | "high";

/**
 * The normalized view of a navigation target that every engine receives.
 * Phase 0 fills these naively; Phase 1 replaces `registrableDomain` (real
 * Public Suffix List) and `skeleton` (punycode decode + TR39 confusable fold).
 */
export interface NormalizedTarget {
  rawUrl: string;
  hostname: string;
  /** eTLD+1 (registrable domain), via the Public Suffix List. */
  registrableDomain: string;
  /** The registrable label without its public suffix, e.g. "paypal". */
  registrableLabel: string;
  /** Everything left of the registrable domain, e.g. "login.account". */
  subdomain: string;
  /** The public suffix, e.g. "com" or "co.uk". */
  publicSuffix: string;
  labels: string[];
  /** True if any label is an IDN punycode label (starts with `xn--`). */
  isPunycode: boolean;
  /** Confusable-folded skeleton of the full hostname (IDN decoded). */
  skeleton: string;
}

/** One piece of evidence produced by an engine. */
export interface Signal {
  /** Which engine emitted this (e.g. "lookalike"). */
  engine: string;
  /** Stable machine code, e.g. "lookalike.skeleton_match". */
  kind: string;
  /** How dangerous this evidence is on its own, 0..1. */
  severity: number;
  /** How much we trust this engine's judgement, 0..1. */
  weight: number;
  /** Human-readable explanation, surfaced in the UI later. */
  detail: string;
  /** True if producing this signal caused data to leave the device. */
  leaked?: boolean;
  /**
   * Raw numbers behind the signal (e.g. ml p / logit / percentile). NEVER
   * rendered by the user-facing UI (P4: the saturated probability misleads);
   * printed by dev tooling only (ui:warning-preview, PHISHGUARD_DEBUG).
   */
  debug?: Record<string, number>;
}

/**
 * The contract every detection engine implements. Phases 1-4 each ship one
 * real engine behind this exact interface, swapping out a Phase 0 stub.
 */
export interface Engine {
  readonly name: string;
  /**
   * If true, the orchestrator only runs this engine once cheaper, local
   * engines have already raised suspicion past `gateThreshold`. This is how
   * the privacy decision is enforced in code: the certificate engine (which
   * may hit the network on Chrome) never sees domains that look fine.
   */
  readonly gatedBySuspicion?: boolean;
  /** Worst-case: can analyzing a URL with this engine send data off-device? */
  readonly mayLeakData: boolean;
  /**
   * True for *suspicion* engines (lookalike, ml-lookalike, cert): a domain the
   * user has vouched for skips these. False for *certainty* engines (blocklist,
   * blocklist-kanon): those run even on an allowlisted domain, because the user
   * may silence a guess but never an already-confirmed malicious verdict. Every
   * engine must state its stance — a new engine has to decide which side it is on.
   */
  readonly bypassableByAllowlist: boolean;
  analyze(target: NormalizedTarget, priorSuspicion: number): Promise<Signal[]>;
  /**
   * Optional: engines whose behavior depends on the user severity implement
   * this (today: ml-lookalike). Called by the controller at init and on every
   * `phishguard.severity` storage change; never called in eval/tests unless the
   * bench opts in (SEVERITY=) — absent calls mean "medium", the calibrated
   * default, so bench numbers are unchanged by construction.
   */
  setSeverity?(severity: Severity): void;
}

/**
 * User-maintained set of registrable domains (eTLD+1) the user has explicitly
 * vouched for. Injected into the orchestrator like the blocklist / certSource.
 * `has` MUST be synchronous — the platform side keeps an in-memory mirror. This
 * is 100% local state; nothing about it ever leaves the device.
 *
 * TWO TIERS (décision utilisateur 2026-07-05, fin de l'« in-silençable »):
 *   - `has`: the ORDINARY trust tier. Silences the *suspicion* engines only
 *     (asymmetric bypass) — a blocklist hit still blocks, so a match stays
 *     visible even on a trusted domain.
 *   - `hasBlocklistOverride`: the REINFORCED tier. The user force-trusted this
 *     domain DESPITE a blocklist match (behind extra interstitial friction), so
 *     the certainty engines are silenced too. Override implies ordinary trust
 *     (`has` returns true for both). Optional: omitted in eval/tests → no
 *     override → byte-for-byte the pre-override flow.
 */
export interface Allowlist {
  has(registrableDomain: string): boolean;
  hasBlocklistOverride?(registrableDomain: string): boolean;
}

/** The orchestrator's output for a single URL. */
export interface Verdict {
  url: string;
  level: VerdictLevel;
  /** Aggregate risk, 0..1. */
  score: number;
  signals: Signal[];
  /** Did evaluating this URL send anything off-device? */
  leaked: boolean;
  /**
   * True when the visited domain is on the user's allowlist. The suspicion
   * engines were skipped; a `block` here can only come from the certainty
   * engines (blocklist). The UI uses this to show the "you approved this site
   * but it is now flagged as malicious" interstitial instead of the usual one.
   */
  userAllowlisted?: boolean;
}

export interface ScoreConfig {
  /** score >= this -> "caution". */
  cautionThreshold: number;
  /** score >= this -> "block". */
  blockThreshold: number;
  /** priorSuspicion >= this -> gated engines are allowed to run. */
  gateThreshold: number;
}
