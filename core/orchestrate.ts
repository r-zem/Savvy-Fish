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
 * *guessing* this site is shady". It does NOT exempt the certainty engines
 * (blocklist): if the site later shows up in a known-phishing feed it still
 * blocks, with `userAllowlisted` set so the UI can explain. The user can never
 * silence an *confirmed* malicious verdict, only a guess. When `allowlist` is
 * omitted (eval, tests), behaviour is byte-for-byte the pre-allowlist flow.
 *
 * An engine throwing must never break navigation, so failures are swallowed
 * into an empty signal list.
 */
export async function evaluateUrl(
  rawUrl: string,
  engines: Engine[],
  cfg: ScoreConfig = DEFAULT_CONFIG,
  allowlist?: Allowlist,
): Promise<Verdict> {
  const target = normalize(rawUrl);

  const allowlisted = allowlist?.has(target.registrableDomain) === true;
  const active = allowlisted
    ? engines.filter((e) => !e.bypassableByAllowlist)
    : engines;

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
