// System-level evaluation: runs the engines COMBINED on a labeled test set and
// reports the real numbers plus who catches what.
//
// Honest-eval expectations (test domains disjoint from train):
//   - blocklist catches ~0 of the test phishing — it was built from train, so a
//     disjoint test is, by design, invisible to it. That's the point: a blocklist
//     does not generalise; its value is freshness. System recall therefore comes
//     from the deterministic + ML engines.
//   - the certificate engine is EXCLUDED here: it's gated escalation (caution ->
//     block) and never creates a flag on its own, so it can't change recall, and
//     querying CT logs for every test URL is neither feasible nor private.
//
//   ML_THRESHOLD=0.68 npx tsx tools/eval-system.ts
//   SEVERITY=high npx tsx tools/eval-system.ts        # mode utilisateur low|medium|high (défaut medium = chiffres de référence)
//   DATASET=train/data/dataset.test.jsonl npx tsx tools/eval-system.ts
//   EVAL_LIMIT=20000 npx tsx tools/eval-system.ts      # default backend = cnn: pure-TS is
//                                                      # ~17 ms/URL, full 160k ≈ 46 min — subsample!
//   ML_MODEL=lightgbm npx tsx tools/eval-system.ts     # fallback backend (fast, full pass OK)
//
// Banc URL-level (tâche 8) : le MÊME outil sur le dataset d'URLs complètes —
// c'est là que le moteur ml-url se mesure (le banc hostname ne peut pas : ses
// entrées `https://host` sont sans chemin, la garde de forme le laisse muet).
//   DATASET=train/data/url/dataset.test.jsonl EVAL_LIMIT=20000 npx tsx tools/eval-system.ts
//   ML_URL=0  — désactive le moteur ml-url (AVANT/APRÈS)
//   LURE=0    — désactive le moteur url-lure (leurres d'URL déterministes) (AVANT/APRÈS)

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename, dirname, join } from "node:path";
import { normalize } from "../core/normalize.js";
import { decide } from "../core/score.js";
import { LookalikeEngine } from "../core/engines/lookalike.js";
import { UrlLureEngine } from "../core/engines/url-lure.js";
import { MlLookalikeEngine } from "../core/engines/ml-lookalike.js";
import { MlUrlLookalikeEngine } from "../core/engines/ml-url.js";
import { BlocklistEngine } from "../core/engines/blocklist.js";
import { SeparatorSwapEngine } from "../core/engines/separator-swap.js";
import { KAnonBlocklistEngine } from "../core/engines/blocklist-kanon.js";
import { KAnonymityBlocklist } from "../core/kanon/blocklist-kanon.js";
import {
  binaryKanonDeps,
  localKanonDeps,
  type KanonDeps,
  type KanonPrefixesArtifact,
  type KanonBucketsArtifact,
} from "../core/kanon/artifacts.js";
import { loadBlocklistFromFile } from "../eval/load-blocklist.js";
import { loadModel, loadUrlModel, type ModelKind } from "../eval/load-model.js";
import { loadLegitDomains, loadPopularDomains, POPULAR_TOP } from "../eval/load-legit.js";
import type { Engine, Severity, Signal } from "../core/types.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATASET = process.env.DATASET ?? join(ROOT, "train", "data", "dataset.test.jsonl");
const BLOCKLIST = join(ROOT, "dist", "blocklist.bloom.json");
const LEGIT_FILE = process.env.LEGIT_FILE ?? join(ROOT, "train", "data", "legit.txt");
const TRANCO_FILE = process.env.TRANCO_FILE ?? join(ROOT, "train", "data", "tranco.txt");
// Purge des hébergeurs abusés dans popularDomains : feed TRAIN seul (discipline
// blocklist — voir loadPopularDomains). PHISH_FEED= pour mesurer un autre feed.
const PHISH_FEED = process.env.PHISH_FEED ?? join(ROOT, "train", "data", "phishing.train.txt");
const ML_MODEL = (process.env.ML_MODEL as ModelKind) || "cnn";
// SEVERITY=low|medium|high : mode de sévérité utilisateur (seuil ML par mode +
// cap « ML seul ⇒ caution max » en low — cf. ml-lookalike.ts). Défaut medium =
// le point calibré : chiffres strictement identiques à avant la feature.
const SEVERITY: Severity = (() => {
  const s = process.env.SEVERITY ?? "medium";
  if (s !== "low" && s !== "medium" && s !== "high") {
    console.error(`  ! SEVERITY invalide: ${s} (attendu low|medium|high)`);
    process.exit(1);
  }
  return s;
})();
// EVAL_LIMIT caps the rows scanned. The pure-TS CnnModel is ~17 ms/URL, so a full
// 160k pass takes ~46 min; use a subsample for the CNN. evaluate.py (onnxruntime)
// stays the authority on the full-test number.
const EVAL_LIMIT = process.env.EVAL_LIMIT ? parseInt(process.env.EVAL_LIMIT, 10) : Infinity;

interface Row { url: string; label: 0 | 1; }

function flagged(signals: Signal[]): boolean {
  return decide("", signals).level !== "ok";
}

async function main() {
  if (!existsSync(DATASET)) {
    console.error(`  ! dataset not found: ${DATASET}`);
    process.exit(1);
  }
  const model = loadModel(ML_MODEL);
  if (!model) {
    console.error(`  ! ML model "${ML_MODEL}" missing — train it first`);
    process.exit(1);
  }
  const threshold = process.env.ML_THRESHOLD ? parseFloat(process.env.ML_THRESHOLD) : model.threshold;
  // ML_THRESHOLD explicite = override numérique : il prime, la table par mode
  // est ignorée pour que le chiffre demandé soit vraiment celui appliqué.
  const severityThresholds = process.env.ML_THRESHOLD ? undefined : model.thresholds;
  const effectiveThreshold = severityThresholds?.[SEVERITY] ?? threshold;

  // Popular registrables (Tranco top-N): external fixed resource, independent of
  // the train/test split — injecting it here is honest and mirrors production.
  const popularDomains = loadPopularDomains(TRANCO_FILE, PHISH_FEED);
  const lookalike = new LookalikeEngine(popularDomains);
  const ml = new MlLookalikeEngine(model.extractor, model.classifier, threshold, model.logitPercentiles, severityThresholds);
  ml.setSeverity(SEVERITY);

  // Moteur CNN URL corroboratif (tâche 8) — actif si la famille cnn_url_* est
  // entraînée, désactivable avec ML_URL=0 (AVANT/APRÈS). Sur un dataset
  // hostname il est muet par construction (garde de forme : pas de chemin).
  const urlModel = process.env.ML_URL === "0" ? null : loadUrlModel();
  const mlUrl = urlModel
    ? new MlUrlLookalikeEngine(urlModel.extractor, urlModel.classifier, urlModel.threshold, urlModel.logitPercentiles, urlModel.thresholds)
    : null;
  mlUrl?.setSeverity(SEVERITY);
  const hasMlUrl = mlUrl !== null;

  // Moteur url-lure (leurres d'URL déterministes : @, IP littérale, redirection
  // embarquée, port exotique) — désactivable avec LURE=0 (AVANT/APRÈS).
  const lure = process.env.LURE === "0" ? null : new UrlLureEngine();
  const hasLure = lure !== null;

  // SeparatorSwapEngine désactivé (rappel 0 % sur PhishTank — corpus inadapté).
  const legitDomains = loadLegitDomains(LEGIT_FILE);
  void legitDomains; // conservé pour réactivation future
  const separatorSwap: Engine | null = null;
  const hasSwap = separatorSwap !== null;

  // Blocklist: Bloom by default, or k-anonymity (exact confirm, no FP) with KANON=1.
  let blocklist: Engine | null = null;
  let blMode = "absent";
  if (process.env.KANON) {
    // Comme la prod : artefact binaire d'abord, la paire JSON en repli.
    const kb = join(ROOT, "dist", "kanon", "kanon.bin");
    const pj = join(ROOT, "dist", "kanon", "prefixes.json");
    const bj = join(ROOT, "dist", "kanon", "buckets.json");
    let kd: KanonDeps | null = null;
    if (existsSync(kb)) {
      kd = binaryKanonDeps(new Uint8Array(readFileSync(kb)));
      blMode = "k-anonymity (kanon.bin)";
    } else if (existsSync(pj) && existsSync(bj)) {
      const pref = JSON.parse(readFileSync(pj, "utf8")) as KanonPrefixesArtifact;
      const buck = JSON.parse(readFileSync(bj, "utf8")) as KanonBucketsArtifact;
      kd = localKanonDeps(pref, buck);
      blMode = "k-anonymity (json)";
    }
    if (kd) {
      const kab = new KAnonymityBlocklist(kd.prefixes, kd.confirmer, kd.prefixBytes);
      blocklist = new KAnonBlocklistEngine(kab, kd.confirmer.mayLeakData);
    }
  } else if (existsSync(BLOCKLIST)) {
    blocklist = new BlocklistEngine(loadBlocklistFromFile(BLOCKLIST));
    blMode = "bloom";
  }
  const hasBlocklist = blocklist !== null;

  const allRows = readFileSync(DATASET, "utf8").split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l) as Row);
  // The dataset is ordered (all phishing, then all legit), so cap with an even
  // stride — NOT first-N — to keep both classes in the subsample.
  let rows = allRows;
  if (allRows.length > EVAL_LIMIT) {
    const step = allRows.length / EVAL_LIMIT;
    rows = Array.from({ length: EVAL_LIMIT }, (_, j) => allRows[Math.floor(j * step)]!);
  }

  // counters
  let tp = 0, fp = 0, tn = 0, fn = 0;
  // Ventilation par NIVEAU de verdict (bannière vs interstitiel) : c'est ici que
  // se lit l'effet du cap du mode low — « flagged » fusionne caution et block.
  let tpBlock = 0, fpBlock = 0;
  let posTotal = 0, negTotal = 0;
  let rB = 0, rL = 0, rS = 0, rM = 0, rU = 0, rLu = 0;    // per-engine recall (alone)
  let incB = 0, incBL = 0, incBLLu = 0, incBLS = 0, incBLSM = 0, incAll = 0; // incremental recall
  let onlyL = 0, onlyM = 0, both = 0, missed = 0;   // positives Venn (det vs ml)
  let onlyU = 0;                                    // rattrapés par ml-url SEUL
  let fpL = 0, fpS = 0, fpM = 0, fpB = 0, fpU = 0, fpLu = 0; // false positives by engine

  let i = 0;
  for (const row of rows) {
    if (++i % 25000 === 0) process.stderr.write(`  ...${i}/${rows.length}\r`);
    let target;
    try { target = normalize(row.url); } catch { continue; }

    // Familiar-domain fast path (P3), mirroring evaluateUrl: a popular
    // registrable skips the suspicion engines; the blocklist always runs.
    const familiar = popularDomains?.has(target.registrableDomain) === true;

    const sL = familiar ? [] : await lookalike.analyze(target, 0);
    const sLu = familiar || !hasLure ? [] : await lure!.analyze(target, 0);
    const sS = familiar || !hasSwap ? [] : await separatorSwap!.analyze(target, 0);
    const sM = familiar ? [] : await ml.analyze(target, 0);
    const sU = familiar || !hasMlUrl ? [] : await mlUrl!.analyze(target, 0);
    const sB = hasBlocklist ? await blocklist!.analyze(target, 0) : [];

    const fL = flagged(sL), fLu = flagged(sLu), fS = flagged(sS), fM = flagged(sM), fU = flagged(sU), fB = flagged(sB);
    const fDet = fL || fLu || fS; // all deterministic engines
    const combined = fDet || fM || fU || fB;
    // Niveau du verdict complet (noisy-OR de TOUS les signaux, comme evaluateUrl).
    const level = decide("", [...sB, ...sL, ...sLu, ...sS, ...sM, ...sU]).level;

    if (row.label === 1) {
      posTotal++;
      if (fB) rB++;
      if (fL) rL++;
      if (fLu) rLu++;
      if (fS) rS++;
      if (fM) rM++;
      if (fU) rU++;
      if (fB) incB++;
      if (fB || fL) incBL++;
      if (fB || fL || fLu) incBLLu++;
      if (fB || fDet) incBLS++;
      if (fB || fDet || fM) incBLSM++;
      if (fB || fDet || fM || fU) incAll++;
      if (fDet && fM) both++;
      else if (fDet) onlyL++;
      else if (fM) onlyM++;
      if (fU && !fDet && !fM && !fB) onlyU++;
      if (!combined) missed++;
      combined ? tp++ : fn++;
      if (level === "block") tpBlock++;
    } else {
      negTotal++;
      if (fL) fpL++;
      if (fLu) fpLu++;
      if (fS) fpS++;
      if (fM) fpM++;
      if (fU) fpU++;
      if (fB) fpB++;
      combined ? fp++ : tn++;
      if (level === "block") fpBlock++;
    }
  }
  process.stderr.write("\r");

  const pct = (a: number, b: number) => (b ? (100 * a / b).toFixed(1) + "%" : "n/a");
  const precision = tp / Math.max(1, tp + fp);
  const recall = tp / Math.max(1, tp + fn);
  const f1 = (2 * precision * recall) / Math.max(1e-9, precision + recall);

  console.log(`\n=== System evaluation (combined engines) ===`);
  console.log(`  dataset: ${DATASET}${rows.length < allRows.length ? ` (subsample ${rows.length}/${allRows.length}, even stride)` : ""}`);
  console.log(`  ML model: ${model.kind}   severity: ${SEVERITY}   ML threshold: ${effectiveThreshold}${SEVERITY === "low" ? "   (cap: ML alone ⇒ caution max)" : ""}   blocklist: ${blMode}   cert: excluded (gated escalation)`);
  console.log(`  ml-url (CNN URL corroboratif): ${hasMlUrl ? `actif (seuil ${urlModel!.thresholds?.[SEVERITY] ?? urlModel!.threshold}, jamais block seul)` : process.env.ML_URL === "0" ? "désactivé (ML_URL=0)" : "absent (cnn_url_* non entraîné)"}`);
  console.log(`  url-lure (leurres d'URL déterministes): ${hasLure ? "actif" : "désactivé (LURE=0)"}`);
  console.log(`  popular domains: ${popularDomains ? `tranco top-${POPULAR_TOP / 1000}k (subdomain-brand demotion + familiar fast path; purge abus: ${existsSync(PHISH_FEED) ? basename(PHISH_FEED) : "AUCUNE (feed absent)"})` : "absent (tranco.txt not found)"}\n`);
  console.log(`  n=${rows.length}  positives=${posTotal}  negatives=${negTotal}`);

  console.log(`\n  --- combined verdict ---`);
  console.log(`    TP ${tp}  FP ${fp}  TN ${tn}  FN ${fn}`);
  console.log(`    precision ${precision.toFixed(3)}   recall ${recall.toFixed(3)}   F1 ${f1.toFixed(3)}   FPR ${pct(fp, negTotal)}`);
  console.log(`    niveaux — phishing: block ${tpBlock} (${pct(tpBlock, posTotal)}) / caution ${tp - tpBlock} ; légitimes: block ${fpBlock} / caution ${fp - fpBlock}`);

  console.log(`\n  --- recall of each engine ALONE (on positives) ---`);
  console.log(`    blocklist        ${pct(rB, posTotal)}   ${hasBlocklist ? "(disjoint test: ~0 by design)" : "(absent)"}`);
  console.log(`    deterministic    ${pct(rL, posTotal)}`);
  console.log(`    url-lure         ${pct(rLu, posTotal)}   ${hasLure ? "" : "(désactivé LURE=0)"}`);
  console.log(`    separator-swap   ${pct(rS, posTotal)}   ${hasSwap ? "" : "(absent: legit list not found)"}`);
  console.log(`    ml               ${pct(rM, posTotal)}`);
  console.log(`    ml-url           ${pct(rU, posTotal)}   ${hasMlUrl ? "(caution seul possible, jamais block seul)" : "(absent/désactivé)"}`);

  console.log(`\n  --- incremental recall (what each engine adds) ---`);
  console.log(`    blocklist                       ${pct(incB, posTotal)}`);
  console.log(`    + deterministic (lookalike)     ${pct(incBL, posTotal)}`);
  console.log(`    + url-lure                      ${pct(incBLLu, posTotal)}`);
  console.log(`    + separator-swap                ${pct(incBLS, posTotal)}`);
  console.log(`    + ml                            ${pct(incBLSM, posTotal)}`);
  console.log(`    + ml-url  (= system recall)     ${pct(incAll, posTotal)}`);

  console.log(`\n  --- positives breakdown (deterministic vs ml) ---`);
  console.log(`    deterministic only   ${onlyL}`);
  console.log(`    ml only              ${onlyM}`);
  console.log(`    both                 ${both}`);
  console.log(`    ml-url only          ${onlyU}   (invisibles à tous les autres moteurs)`);
  console.log(`    missed by all        ${missed}`);

  console.log(`\n  --- false positives by engine (on legit) ---`);
  console.log(`    deterministic    ${fpL}   (${pct(fpL, negTotal)})`);
  console.log(`    url-lure         ${fpLu}   (${pct(fpLu, negTotal)})`);
  console.log(`    separator-swap   ${fpS}   (${pct(fpS, negTotal)})`);
  console.log(`    ml               ${fpM}   (${pct(fpM, negTotal)})`);
  console.log(`    ml-url           ${fpU}   (${pct(fpU, negTotal)})`);
  console.log(`    blocklist        ${fpB}   (${pct(fpB, negTotal)})\n`);
}

main();
