// Splits raw corpora into disjoint train/test sets WITHOUT leakage.
//
// The catch: splitting by URL leaks. Two URLs of the same phishing domain could
// land on opposite sides, and the blocklist (host-level keys) plus the ML
// (near-identical domain features) would then "see" the test domain during
// training. So we group by registrable domain (eTLD+1) and send each whole
// domain to one side only. Same idea as a grouped/blocked CV split.
//
// Inputs  (env, with defaults):
//   PHISHING_FILE=train/data/phishing.txt
//   LEGIT_FILE=train/data/legit.txt
//   OUT_DIR=train/data        (output names derive from the input basenames)
//   HTTP_ONLY=1               (drop non-http(s) lines — for URL corpora)
//   TEST_PCT=20   SEED=42
// Outputs: <OUT_DIR>/<basename>.{train,test}.txt
//
//   npx tsx tools/split-corpus.ts          # hostname family (default files)
//   npm run data:url:split                 # URL family (train/data/url/)
//
// COORDINATION across corpus families (hostname vs URL): the side is a pure
// function of hash(registrable, SEED) — with the same SEED and TEST_PCT, the
// same registrable domain lands on the same side in every family. Do NOT
// change SEED/TEST_PCT for one family only.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, basename } from "node:path";
import { normalize } from "../core/normalize.js";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "train", "data");
const OUT_DIR = process.env.OUT_DIR ?? DATA;
const HTTP_ONLY = process.env.HTTP_ONLY === "1";
const TEST_PCT = num(process.env.TEST_PCT, 20);
const SEED = num(process.env.SEED, 42);

function num(v: string | undefined, d: number): number {
  const n = v ? parseInt(v, 10) : NaN;
  return Number.isNaN(n) ? d : n;
}

function readLines(path: string): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

// FNV-1a 32-bit: deterministic, well-distributed, dependency-free.
function hash(s: string): number {
  let h = 0x811c9dc5 ^ SEED;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function groupKey(line: string): string {
  // Registrable domain first; hostname for hosts without one (IP literals), so
  // every URL of the same host still groups together. For hostname corpora the
  // line IS the hostname, so this is the same key as before.
  const n = normalize(line);
  return n.registrableDomain || n.hostname || line.toLowerCase();
}

function splitClass(lines: string[], name: string) {
  const seen = new Set<string>();
  const train: string[] = [];
  const test: string[] = [];
  const trainDomains = new Set<string>();
  const testDomains = new Set<string>();

  for (const line of lines) {
    if (seen.has(line)) continue;
    seen.add(line);
    const dom = groupKey(line);
    const toTest = hash(dom) % 100 < TEST_PCT;
    (toTest ? test : train).push(line);
    (toTest ? testDomains : trainDomains).add(dom);
  }

  // Hard guarantee: no registrable domain appears in both sides.
  for (const d of testDomains) {
    if (trainDomains.has(d)) throw new Error(`leak: domain ${d} in both splits`);
  }

  writeFileSync(join(OUT_DIR, `${name}.train.txt`), train.join("\n") + "\n");
  writeFileSync(join(OUT_DIR, `${name}.test.txt`), test.join("\n") + "\n");
  console.log(
    `  ${name}: ${lines.length} lines (${seen.size} unique) ` +
      `-> train ${train.length} (${trainDomains.size} domains) / ` +
      `test ${test.length} (${testDomains.size} domains)`,
  );
}

function httpOnly(lines: string[], name: string): string[] {
  if (!HTTP_ONLY) return lines;
  const kept = lines.filter((l) => /^https?:\/\//i.test(l));
  const dropped = lines.length - kept.length;
  if (dropped) console.log(`  ${name}: dropped ${dropped} non-http(s) lines`);
  return kept;
}

function main(): void {
  const phishingFile = process.env.PHISHING_FILE ?? join(DATA, "phishing.txt");
  const legitFile = process.env.LEGIT_FILE ?? join(DATA, "legit.txt");
  const phishingName = basename(phishingFile).replace(/\.txt$/, "");
  const legitName = basename(legitFile).replace(/\.txt$/, "");
  const phishing = httpOnly(readLines(phishingFile), phishingName);
  const legit = httpOnly(readLines(legitFile), legitName);
  if (!phishing.length || !legit.length) {
    console.error(`  ! need ${phishingFile} and ${legitFile}`);
    process.exit(1);
  }
  console.log(`  splitting by registrable domain, test=${TEST_PCT}% seed=${SEED}`);
  splitClass(phishing, phishingName);
  splitClass(legit, legitName);
  console.log("  done. train -> model + blocklist;  test -> evaluate only.");
}

main();
