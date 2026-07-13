import { evaluateUrl } from "../core/orchestrate.js";
import { buildEngines, type Platform } from "../core/engines/index.js";
import { loadBlocklistFromFile } from "./load-blocklist.js";
import { FixtureCertSource } from "./fixture-cert-source.js";
import { loadModel, loadUrlModel } from "./load-model.js";
import { loadPopularDomains } from "./load-legit.js";
import { BloomFilter } from "../core/bloom.js";
import { DATASET, type LabeledUrl } from "./dataset.js";
import { computeMetrics, isFlagged } from "./metrics.js";
import type { Verdict } from "../core/types.js";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ARTIFACT = join(ROOT, "dist", "blocklist.bloom.json");
const TRANCO = join(ROOT, "train", "data", "tranco.txt");
// Purge hébergeurs abusés : feed TRAIN seul, comme la blocklist (cf. load-legit.ts).
const PHISH_FEED = join(ROOT, "train", "data", "phishing.train.txt");

// CI gates. The bench fails (exit 1) if either is breached.
// Privacy is gated on leaks over LEGIT sites: the promise is that *normal*
// browsing never leaves the device. Leaks on actual phishing (which we are
// about to warn on anyway) are expected and not penalised.
const CI_MAX_FPR = 0.1;
const CI_MAX_LEGIT_LEAK_RATE = 0.1;

async function main() {
  const platform = (process.argv[2] as Platform) ?? "chrome";
  let blocklist: BloomFilter | undefined;
  if (existsSync(ARTIFACT)) {
    blocklist = loadBlocklistFromFile(ARTIFACT);
  } else {
    console.warn("  ! blocklist artifact missing — run `npm run build:blocklist` first\n");
  }
  const model = loadModel();
  if (!model) {
    console.warn("  ! ML model missing — run `npm run train` (gen + extract + python train)\n");
  }
  const popularDomains = loadPopularDomains(TRANCO, PHISH_FEED);
  const engines = buildEngines(platform, {
    blocklist,
    certSource: new FixtureCertSource(platform),
    ml: model ?? undefined,
    // CNN URL corroboratif (tâche 8) — absent tant que non entraîné (dégradation douce).
    mlUrl: loadUrlModel() ?? undefined,
    popularDomains,
  });

  const rows: { item: LabeledUrl; verdict: Verdict }[] = [];
  for (const item of DATASET) {
    // popularDomains mirrors production: familiar registrables skip suspicion (P3).
    const verdict = await evaluateUrl(item.url, engines, undefined, undefined, popularDomains);
    rows.push({ item, verdict });
  }

  printTable(platform, rows);
  const m = computeMetrics(rows);
  printMetrics(platform, m);

  const legitLeakRate = m.legitTotal ? m.leaksOnLegit / m.legitTotal : 0;
  let failed = false;
  if (m.fpr > CI_MAX_FPR) {
    console.error(`\n  CI FAIL: false-positive rate ${pct(m.fpr)} > budget ${pct(CI_MAX_FPR)}`);
    failed = true;
  }
  if (legitLeakRate > CI_MAX_LEGIT_LEAK_RATE) {
    console.error(`  CI FAIL: legit-site leak rate ${pct(legitLeakRate)} > budget ${pct(CI_MAX_LEGIT_LEAK_RATE)}`);
    failed = true;
  }
  if (failed) process.exit(1);
  console.log("\n  CI gates passed.\n");
}

function printTable(platform: Platform, rows: { item: LabeledUrl; verdict: Verdict }[]) {
  console.log(`\n=== PhishGuard eval — platform: ${platform} ===\n`);
  const head = pad("LABEL", 9) + pad("VERDICT", 9) + pad("SCORE", 7) + pad("LEAK", 6) + "URL";
  console.log(head);
  console.log("-".repeat(head.length + 20));
  for (const { item, verdict } of rows) {
    const flag = isFlagged(verdict);
    const correct = (item.label === "phishing") === flag ? " " : "x"; // x marks a mistake
    console.log(
      correct + " " +
      pad(item.label, 9) +
      pad(verdict.level, 9) +
      pad(verdict.score.toFixed(2), 7) +
      pad(verdict.leaked ? "yes" : "-", 6) +
      shorten(item.url),
    );
  }
}

function printMetrics(platform: Platform, m: ReturnType<typeof computeMetrics>) {
  console.log("\n--- metrics ---");
  console.log(`  TP ${m.tp}  FP ${m.fp}  TN ${m.tn}  FN ${m.fn}  (n=${m.total})`);
  console.log(`  precision ${m.precision.toFixed(3)}   recall ${m.recall.toFixed(3)}   F1 ${m.f1.toFixed(3)}`);
  console.log(`  false-positive rate ${pct(m.fpr)}   accuracy ${pct(m.accuracy)}`);
  console.log(`  privacy: ${m.leaksOnLegit}/${m.legitTotal} LEGIT sites leaked (${pct(m.leaksOnLegit / Math.max(1, m.legitTotal))}) — the figure that matters [${platform}]`);
  console.log(`  privacy: ${m.leaks}/${m.total} URLs leaked overall (mostly phishing we block) [${platform}]`);
}

function pad(s: string, n: number): string {
  return (s + " ".repeat(n)).slice(0, n);
}
function shorten(u: string): string {
  return u.replace(/^https?:\/\//, "").replace(/\/$/, "");
}
function pct(x: number): string {
  return (x * 100).toFixed(1) + "%";
}

main();
