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
//   TEST_PCT=20   SEED=42
// Outputs: train/data/{phishing,legit}.{train,test}.txt
//
//   npx tsx tools/split-corpus.ts

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { normalize } from "../core/normalize.js";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "train", "data");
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
  return normalize(line).registrableDomain || line.toLowerCase();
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

  writeFileSync(join(DATA, `${name}.train.txt`), train.join("\n") + "\n");
  writeFileSync(join(DATA, `${name}.test.txt`), test.join("\n") + "\n");
  console.log(
    `  ${name}: ${lines.length} lines (${seen.size} unique) ` +
      `-> train ${train.length} (${trainDomains.size} domains) / ` +
      `test ${test.length} (${testDomains.size} domains)`,
  );
}

function main(): void {
  const phishing = readLines(process.env.PHISHING_FILE ?? join(DATA, "phishing.txt"));
  const legit = readLines(process.env.LEGIT_FILE ?? join(DATA, "legit.txt"));
  if (!phishing.length || !legit.length) {
    console.error("  ! need train/data/phishing.txt and train/data/legit.txt");
    process.exit(1);
  }
  console.log(`  splitting by registrable domain, test=${TEST_PCT}% seed=${SEED}`);
  splitClass(phishing, "phishing");
  splitClass(legit, "legit");
  console.log("  done. train -> model + blocklist;  test -> evaluate only.");
}

main();
