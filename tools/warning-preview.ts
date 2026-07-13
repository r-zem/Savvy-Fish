// Manual-validation helper for the Phase 5 UI surfaces. Runs a URL through the
// REAL engine stack (same buildEngines + evaluateUrl as the eval) and prints the
// verdict, the toolbar badge, and file:// URLs to eyeball each surface with the
// verdict encoded exactly as the background would (platform/shared/{warning,surface}.ts):
//   - popup        (always)
//   - banner-demo  (on `caution`)
//   - interstitial (on `block`)
//
//   npx tsx tools/warning-preview.ts                         # a real feeds/ block
//   npx tsx tools/warning-preview.ts <url>
//   npx tsx tools/warning-preview.ts <url> --allowlisted     # the "approved yet blocked" variant
//   SEVERITY=low|medium|high ...                             # réglage popup « Protection » (défaut medium)
//
// --allowlisted (or ALLOWLISTED=1) injects an allowlist containing the domain: the
// suspicion engines are bypassed but the blocklist still fires, so
// verdict.userAllowlisted === true and the block page shows the blunter "you
// approved this, but it's now flagged" message.

import { evaluateUrl } from "../core/orchestrate.js";
import { buildEngines, type EngineDeps } from "../core/engines/index.js";
import { normalize } from "../core/normalize.js";
import { loadBlocklistFromFile } from "../eval/load-blocklist.js";
import { loadPopularDomains } from "../eval/load-legit.js";
import { loadModel, loadUrlModel } from "../eval/load-model.js";
import {
  binaryKanonDeps,
  localKanonDeps,
  type KanonPrefixesArtifact,
  type KanonBucketsArtifact,
} from "../core/kanon/artifacts.js";
import { buildWarningUrl } from "../platform/shared/warning.js";
import { badgeForVerdict, surfaceQuery } from "../platform/shared/surface.js";
import type { Allowlist, Severity } from "../core/types.js";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ARTIFACT = join(ROOT, "dist", "blocklist.bloom.json");
const KANON_BIN = join(ROOT, "dist", "kanon", "kanon.bin");
const KANON_PREFIXES = join(ROOT, "dist", "kanon", "prefixes.json");
const KANON_BUCKETS = join(ROOT, "dist", "kanon", "buckets.json");
const TRANCO = join(ROOT, "train", "data", "tranco.txt");
// Purge des hébergeurs abusés : feed COMPLET, comme build-ext (on reflète la prod).
const PHISH_FEED = join(ROOT, "train", "data", "phishing.txt");
const uiPage = (name: string) => pathToFileURL(join(ROOT, "ui", name)).href;

async function main() {
  const args = process.argv.slice(2);
  // Accept the flag OR an env var: `--allowlisted` can be swallowed by npm if it
  // lands before the `--` separator; `ALLOWLISTED=1` always reaches the process.
  const allowlisted = args.includes("--allowlisted") || process.env.ALLOWLISTED === "1";
  const url = args.find((a) => !a.startsWith("--")) ?? "https://account-security-check.info/verify";

  // Engine wiring mirrors production: ML backend (default: cnn) + k-anonymity
  // blocklist (0 FP — a blocklist FP is unsilenceable by design), Bloom fallback.
  const model = loadModel();
  const urlModel = loadUrlModel(); // CNN URL corroboratif (tâche 8), comme la prod
  const deps: EngineDeps = {
    popularDomains: loadPopularDomains(TRANCO, PHISH_FEED),
    ml: model ?? undefined,
    mlUrl: urlModel ?? undefined,
  };
  let blMode: string;
  if (existsSync(KANON_BIN)) {
    deps.kanon = binaryKanonDeps(new Uint8Array(readFileSync(KANON_BIN)));
    blMode = "k-anonymity kanon.bin (défaut prod, confirmation exacte locale)";
  } else if (existsSync(KANON_PREFIXES) && existsSync(KANON_BUCKETS)) {
    deps.kanon = localKanonDeps(
      JSON.parse(readFileSync(KANON_PREFIXES, "utf8")) as KanonPrefixesArtifact,
      JSON.parse(readFileSync(KANON_BUCKETS, "utf8")) as KanonBucketsArtifact,
    );
    blMode = "k-anonymity json (défaut prod, confirmation exacte locale)";
  } else if (existsSync(ARTIFACT)) {
    deps.blocklist = loadBlocklistFromFile(ARTIFACT);
    blMode = "bloom (fallback banc — `npm run build:kanon` pour le défaut prod)";
  } else {
    console.error("! blocklist artifact missing — run `npm run build:kanon` (prod) or `npm run build:blocklist`");
    process.exit(1);
  }

  const engines = buildEngines("chrome", deps);

  // Sévérité utilisateur (réglage popup « Protection ») : même application que
  // le contrôleur (Engine.setSeverity), pour prévisualiser le mode choisi.
  const severity = (process.env.SEVERITY ?? "medium") as Severity;
  if (!["low", "medium", "high"].includes(severity)) {
    console.error(`! SEVERITY invalide: ${severity} (attendu low|medium|high)`);
    process.exit(1);
  }
  for (const e of engines) e.setSeverity?.(severity);

  const domain = normalize(url).registrableDomain;
  const allowlist: Allowlist | undefined = allowlisted ? { has: (d) => d === domain } : undefined;

  const verdict = await evaluateUrl(url, engines, undefined, allowlist, deps.popularDomains);

  const badge = badgeForVerdict(verdict.level);
  console.log(`\nURL       : ${url}`);
  console.log(`mode      : ${allowlisted ? "ALLOWLISTED (domaine approuvé injecté)" : "normal"}`);
  console.log(`blocklist : ${blMode}`);
  console.log(`ml        : ${model ? `${model.kind} (sévérité ${severity}, seuil ${(model.thresholds?.[severity] ?? model.threshold).toFixed(3)})` : "absent — entraîner d'abord"}`);
  console.log(`verdict   : ${verdict.level}  (score ${verdict.score.toFixed(2)})`);
  console.log(`userAllowlisted : ${verdict.userAllowlisted === true}`);
  console.log(`signals   : ${verdict.signals.map((s) => s.kind).join(", ") || "(none)"}`);
  // P4 : la proba brute ne s'affiche plus dans l'UI — elle reste lisible ici (debug).
  for (const s of verdict.signals) {
    if (!s.debug) continue;
    const nums = Object.entries(s.debug)
      .map(([k, v]) => `${k}=${Number.isInteger(v) ? v : v.toFixed(4)}`)
      .join("  ");
    console.log(`  debug ${s.kind} : ${nums}`);
  }
  console.log(`badge     : "${badge.text}" ${badge.color}  — ${badge.title}`);

  const q = surfaceQuery(verdict, allowlisted);
  console.log("\nOpen these in a browser to preview the Phase 5 surfaces:\n");
  console.log(`  popup : ${uiPage("popup.html")}?${q}`);
  if (verdict.level === "caution") {
    console.log(`  banner: ${uiPage("banner-demo.html")}?${q}`);
  }
  if (verdict.level === "block") {
    console.log(`  interstitial: ${buildWarningUrl(uiPage("warning.html"), verdict)}`);
  }
  console.log("");
}

main();
