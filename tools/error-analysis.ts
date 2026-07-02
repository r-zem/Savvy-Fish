// Error analysis on the held-out test set: runs the system, isolates the
// phishing it MISSES (false negatives), and describes them — both aggregate
// stats (vs caught phishing and vs legit, so you see which dimension separates
// them) and a raw sample to read. The goal is to turn "add more features" into
// "add THESE features".
//
// It also measures the separator-swap case directly (cas-tartampion.fr imitating
// cas.tartampion.fr): how many misses become a known-legit domain when you treat
// '-' as '.'. That quantifies whether a dedicated engine is worth building.
//
//   SAMPLE=40 npx tsx tools/error-analysis.ts
//   DATASET=train/data/dataset.test.jsonl LEGIT_FILE=train/data/legit.train.txt npx tsx tools/error-analysis.ts

import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { normalize } from "../core/normalize.js";
import { decide } from "../core/score.js";
import { parse } from "tldts";
import { LookalikeEngine } from "../core/engines/lookalike.js";
import { MlLookalikeEngine } from "../core/engines/ml-lookalike.js";
import { BlocklistEngine } from "../core/engines/blocklist.js";
import { loadBlocklistFromFile } from "../eval/load-blocklist.js";
import { loadModel } from "../eval/load-model.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATASET = process.env.DATASET ?? join(ROOT, "train", "data", "dataset.test.jsonl");
const LEGIT_FILE = process.env.LEGIT_FILE ?? join(ROOT, "train", "data", "legit.train.txt");
const BLOCKLIST = join(ROOT, "dist", "blocklist.bloom.json");
const SAMPLE = process.env.SAMPLE ? parseInt(process.env.SAMPLE, 10) : 40;
const RISKY_TLD = new Set(["xyz", "top", "online", "live", "click", "link", "info", "shop", "icu", "cyou", "rest"]);

interface Row { url: string; label: 0 | 1; }
interface Stats {
  urlLen: number; hostLen: number; labelLen: number; subDepth: number;
  hostDigits: number; hyphens: number; pathLen: number; pathSegs: number;
  entropy: number; isIp: number; hasAt: number; brandInUrl: number;
  riskyTld: number; sepSwapHit: number;
}

function entropy(s: string): number {
  if (!s) return 0;
  const f: Record<string, number> = {};
  for (const c of s) f[c] = (f[c] ?? 0) + 1;
  let h = 0;
  for (const k in f) { const p = f[k]! / s.length; h -= p * Math.log2(p); }
  return h;
}

const BRANDS = ["paypal", "microsoft", "apple", "amazon", "google", "netflix", "facebook", "whatsapp", "instagram", "bank", "secure", "login", "verify", "account"];

function urlStats(rawUrl: string, legit: Set<string>): Stats | null {
  let u: URL;
  try { u = new URL(/^[a-z]+:\/\//i.test(rawUrl) ? rawUrl : "https://" + rawUrl); } catch { return null; }
  const t = normalize(rawUrl);
  const host = u.hostname;
  const path = u.pathname + u.search;
  const lower = rawUrl.toLowerCase();
  const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? 1 : 0;

  // separator-swap: does replacing '-' with '.' in the host yield a legit domain?
  let sepSwapHit = 0;
  if (host.includes("-")) {
    const swapped = host.replace(/-/g, ".");
    const reg = parse(swapped).domain;
    if (reg && legit.has(reg) && !legit.has(t.registrableDomain)) sepSwapHit = 1;
  }

  return {
    urlLen: rawUrl.length,
    hostLen: host.length,
    labelLen: t.registrableLabel.length,
    subDepth: t.subdomain ? t.subdomain.split(".").length : 0,
    hostDigits: (host.match(/\d/g) ?? []).length,
    hyphens: (host.match(/-/g) ?? []).length,
    pathLen: path.length,
    pathSegs: path.split("/").filter(Boolean).length,
    entropy: entropy(host.replace(/[^a-z0-9]/g, "")),
    isIp,
    hasAt: lower.includes("@") ? 1 : 0,
    brandInUrl: BRANDS.some((b) => lower.includes(b)) ? 1 : 0,
    riskyTld: RISKY_TLD.has(t.publicSuffix) ? 1 : 0,
    sepSwapHit,
  };
}

function mean(xs: number[], k: keyof Stats): number {
  return xs.length ? (xs as unknown as Stats[]).reduce((a, s) => a + s[k], 0) / xs.length : 0;
}

async function main() {
  const model = loadModel();
  if (!model || !existsSync(DATASET)) {
    console.error("  ! need a trained model and dataset.test.jsonl"); process.exit(1);
  }
  const legit = new Set<string>();
  if (existsSync(LEGIT_FILE)) {
    for (const l of readFileSync(LEGIT_FILE, "utf8").split(/\r?\n/)) {
      const d = l.trim(); if (d && !d.startsWith("#")) { const r = parse(/^[a-z]+:\/\//i.test(d) ? d : "https://" + d).domain; if (r) legit.add(r); }
    }
  }

  const lookalike = new LookalikeEngine();
  const ml = new MlLookalikeEngine(model.extractor, model.classifier, model.threshold);
  const blocklist = existsSync(BLOCKLIST) ? new BlocklistEngine(loadBlocklistFromFile(BLOCKLIST)) : null;

  const rows = readFileSync(DATASET, "utf8").split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l) as Row);

  const missed: Stats[] = [], caught: Stats[] = [], legitS: Stats[] = [];
  const missedUrls: string[] = [];
  const missedProbs: number[] = [];
  let i = 0;
  for (const row of rows) {
    if (++i % 25000 === 0) process.stderr.write(`  ...${i}/${rows.length}\r`);
    const target = (() => { try { return normalize(row.url); } catch { return null; } })();
    if (!target) continue;
    const sigs = [...await lookalike.analyze(target, 0), ...await ml.analyze(target, 0), ...(blocklist ? await blocklist.analyze(target, 0) : [])];
    const flag = decide("", sigs).level !== "ok";
    const st = urlStats(row.url, legit);
    if (!st) continue;
    if (row.label === 1) {
      if (flag) caught.push(st);
      else {
        missed.push(st);
        missedProbs.push(await model.classifier.predict(model.extractor.extract(target)));
        if (missedUrls.length < 200000) missedUrls.push(row.url);
      }
    } else legitS.push(st);
  }
  process.stderr.write("\r");

  const keys: (keyof Stats)[] = ["urlLen", "hostLen", "labelLen", "subDepth", "hostDigits", "hyphens", "pathLen", "pathSegs", "entropy", "isIp", "hasAt", "brandInUrl", "riskyTld", "sepSwapHit"];
  console.log(`\n=== Error analysis on ${DATASET} ===`);
  console.log(`  phishing: ${missed.length + caught.length}   caught: ${caught.length}   MISSED: ${missed.length} (${(100 * missed.length / Math.max(1, missed.length + caught.length)).toFixed(1)}%)\n`);
  console.log(`  feature              missed   caught    legit`);
  console.log(`  ${"-".repeat(46)}`);
  for (const k of keys) {
    const m = mean(missed as never, k), c = mean(caught as never, k), l = mean(legitS as never, k);
    console.log(`  ${k.padEnd(18)} ${m.toFixed(2).padStart(7)} ${c.toFixed(2).padStart(8)} ${l.toFixed(2).padStart(8)}`);
  }
  console.log(`\n  (isIp/hasAt/brandInUrl/riskyTld/sepSwapHit are rates 0..1)`);

  // TLD tally among misses
  const tlds: Record<string, number> = {};
  for (const u of missedUrls) { const s = normalize(u).publicSuffix || "?"; tlds[s] = (tlds[s] ?? 0) + 1; }
  const topTlds = Object.entries(tlds).sort((a, b) => b[1] - a[1]).slice(0, 10);
  console.log(`\n  top TLDs among missed: ${topTlds.map(([t, n]) => `${t}(${n})`).join("  ")}`);

  const sepSwap = missed.filter((s) => s.sepSwapHit).length;
  console.log(`  separator-swap misses (cas-tartampion type): ${sepSwap} (${(100 * sepSwap / Math.max(1, missed.length)).toFixed(1)}% of misses)`);

  // ML probability of misses: the key diagnostic.
  const thr = model.threshold;
  const buckets: [string, (p: number) => boolean][] = [
    ["[0.00,0.10)", (p) => p < 0.1],
    ["[0.10,0.30)", (p) => p >= 0.1 && p < 0.3],
    ["[0.30,0.50)", (p) => p >= 0.3 && p < 0.5],
    [`[0.50,thr=${thr})`, (p) => p >= 0.5 && p < thr],
  ];
  console.log(`\n  --- ML probability of misses (threshold vs representation) ---`);
  for (const [label, test] of buckets) {
    const c = missedProbs.filter(test).length;
    console.log(`    ${label.padEnd(16)} ${String(c).padStart(7)}  (${(100 * c / Math.max(1, missedProbs.length)).toFixed(1)}%)`);
  }
  console.log(`    interpretation: mass near [0.50,thr) -> lower the threshold; mass in [0.00,0.10) -> features are blind`);

  // raw sample
  const sample = [...missedUrls].sort(() => Math.random() - 0.5).slice(0, SAMPLE);
  console.log(`\n  --- ${sample.length} missed URLs (random sample) ---`);
  for (const u of sample) console.log(`    ${u}`);
  console.log();
}

main();
