import type { Engine, Verdict, ScoreConfig, NormalizedTarget, Signal, Allowlist } from "./types.js";
import { normalize } from "./normalize.js";
import { combine, decide, DEFAULT_CONFIG } from "./score.js";

/**
 * The single entry point both platforms call on a navigation event.
 *
 * Flow:
 *   1. Normalize the URL once.
 *   2. If the user has vouched for this domain, drop the *suspicion* engines
 *      (asymmetric bypass — see below) but keep the *certainty* engines.
 *   3. Run all *non-gated* engines (cheap, local) concurrently.
 *   4. Compute prior suspicion from their signals.
 *   5. Only if suspicion clears `gateThreshold`, run *gated* engines
 *      (e.g. the certificate engine, which may touch the network on Chrome).
 *      This is the privacy gate: clean-looking domains never reach an engine
 *      that could leak data.
 *   6. Aggregate everything into a verdict.
 *
 * ASYMMETRIC ALLOWLIST BYPASS. A domain on the user's allowlist skips the
 * suspicion engines (lookalike, ml-lookalike, cert) — the user is saying "stop
 * *guessing* this site is shady". Ordinary trust does NOT exempt the certainty
 * engines (blocklist): if the site shows up in a known-phishing feed it still
 * blocks, with `userAllowlisted` set so the UI can explain. When `allowlist` is
 * omitted (eval, tests), behaviour is byte-for-byte the pre-allowlist flow.
 *
 * REINFORCED BLOCKLIST OVERRIDE (décision utilisateur 2026-07-05, fin de
 * l'« in-silençable »). A blocklist FP (poisoned feed: whole www.google.com
 * banned) used to be unsilenceable. Now a domain the user *force-trusted* behind
 * extra interstitial friction (`hasBlocklistOverride`) ALSO skips the certainty
 * engines — the block becomes durably silenceable. This is a SECOND, stronger
 * tier than the ordinary allowlist: a plain trust still lets the blocklist fire
 * (so the match stays visible); only the reinforced override silences it. The
 * asymmetry survives — the user silences a guess with one click, a *fact* only
 * with the reinforced confirmation.
 *
 * FAMILIAR-DOMAIN FAST PATH (same asymmetry, different trigger). A registrable
 * in `popularDomains` (Tranco top-N minus private PSL suffixes) also skips the
 * suspicion engines: those exist to catch *imitations* of popular sites, never
 * need to run ON the popular site itself. Two guarantees follow: a suspicion FP
 * on a well-known site becomes structurally impossible, and the bulk of real
 * browsing skips the ~17 ms ML engine (~0-1 ms verdict). A compromised popular
 * site is still caught: the certainty engines run on every URL. Unlike the
 * allowlist, this sets no marker on the verdict — an ok here is an ordinary ok.
 *
 * An engine throwing must never break navigation, so failures are swallowed
 * into an empty signal list.
 */
export async function evaluateUrl(
  rawUrl: string,
  engines: Engine[],
  cfg: ScoreConfig = DEFAULT_CONFIG,
  allowlist?: Allowlist,
  popularDomains?: ReadonlySet<string>,
): Promise<Verdict> {
  const target = normalize(rawUrl);

  const reg = target.registrableDomain;
  const allowlisted = allowlist?.has(reg) === true;
  const overridden = allowlist?.hasBlocklistOverride?.(reg) === true;
  const familiar = allowlisted || popularDomains?.has(reg) === true;
  // Two independent skips: familiarity drops the *suspicion* engines; a reinforced
  // override drops the *certainty* engines (the only non-bypassable ones — the
  // blocklist). A domain with neither runs everything (eval/tests path).
  const active = engines.filter((e) => {
    if (familiar && e.bypassableByAllowlist) return false;
    if (overridden && !e.bypassableByAllowlist) return false;
    return true;
  });

  const open = active.filter((e) => !e.gatedBySuspicion);
  const gated = active.filter((e) => e.gatedBySuspicion);

  const openSignals = (
    await Promise.all(open.map((e) => safeAnalyze(e, target, 0)))
  ).flat();

  const prior = combine(openSignals);

  let gatedSignals: Signal[] = [];
  if (prior >= cfg.gateThreshold && gated.length > 0) {
    gatedSignals = (
      await Promise.all(gated.map((e) => safeAnalyze(e, target, prior)))
    ).flat();
  }

  const verdict = decide(rawUrl, [...openSignals, ...gatedSignals], cfg);
  if (allowlisted) verdict.userAllowlisted = true;
  return verdict;
}

async function safeAnalyze(
  engine: Engine,
  target: NormalizedTarget,
  prior: number,
): Promise<Signal[]> {
  try {
    return await engine.analyze(target, prior);
  } catch (err) {
    // Defensive: a misbehaving engine should degrade detection, not block the user.
    if (process.env.PHISHGUARD_DEBUG) {
      console.error(`[orchestrate] engine "${engine.name}" threw:`, err);
    }
    return [];
  }
}
