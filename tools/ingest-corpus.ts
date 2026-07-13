// Turn REAL corpora into the dataset the pipeline expects. Drop two files in
// train/data/ and run this instead of gen-dataset.ts:
//
//   train/data/phishing.txt   one phishing URL per line   (PhishTank/OpenPhish)
//   train/data/legit.txt      one legit domain per line    (Tranco top list)
//
//   npx tsx tools/ingest-corpus.ts            # uses both files as-is
//   MAX_PER_CLASS=200000 npx tsx tools/ingest-corpus.ts   # cap + balance
//   BALANCE=0 npx tsx tools/ingest-corpus.ts  # keep the natural imbalance
//
// By default the two classes are balanced to the smaller one (LightGBM was
// trained this way). Set BALANCE=0 to keep ALL of each class (capped per class
// by MAX_PER_CLASS, or independently by MAX_PHISH / MAX_LEGIT) — the CNN
// exploits the real imbalance with class weights instead of discarding legit.
//
// Output: train/data/dataset.jsonl  ->  then run data:features and train.py.

import { readFileSync, existsSync, openSync, writeSync, closeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "train", "data");
const MAX = process.env.MAX_PER_CLASS ? parseInt(process.env.MAX_PER_CLASS, 10) : Infinity;
const MAX_PHISH = process.env.MAX_PHISH ? parseInt(process.env.MAX_PHISH, 10) : MAX;
const MAX_LEGIT = process.env.MAX_LEGIT ? parseInt(process.env.MAX_LEGIT, 10) : MAX;
const BALANCE = (process.env.BALANCE ?? "1") !== "0";
const PHISHING_FILE = process.env.PHISHING_FILE ?? join(DATA, "phishing.txt");
const LEGIT_FILE = process.env.LEGIT_FILE ?? join(DATA, "legit.txt");
const OUT_FILE = process.env.OUT_FILE ?? join(DATA, "dataset.jsonl");

function readLines(path: string): string[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

function normalizeEntry(line: string): string {
  // Accept bare domains or full URLs; the feature pipeline canonicalizes later.
  return /^[a-z]+:\/\//i.test(line) ? line : "https://" + line;
}

function take(arr: string[], n: number): string[] {
  return n === Infinity ? arr : arr.slice(0, n);
}

function main(): void {
  const phishing = [...new Set(readLines(PHISHING_FILE).map(normalizeEntry))];
  const legit = [...new Set(readLines(LEGIT_FILE).map(normalizeEntry))];

  if (phishing.length === 0 || legit.length === 0) {
    console.error(`  ! need ${PHISHING_FILE} and ${LEGIT_FILE}`);
    process.exit(1);
  }

  let nPhish: number, nLegit: number;
  if (BALANCE) {
    // Balance to the smaller class (capped by MAX) so the model isn't skewed.
    nPhish = nLegit = Math.min(MAX, phishing.length, legit.length);
  } else {
    // Keep the natural imbalance; cap each class independently.
    nPhish = Math.min(MAX_PHISH, phishing.length);
    nLegit = Math.min(MAX_LEGIT, legit.length);
  }
  // Chunked writes: on multi-million-row corpora a single join() would exceed
  // V8's max string length.
  const fd = openSync(OUT_FILE, "w");
  let buf: string[] = [];
  let total = 0;
  const flush = () => {
    if (buf.length) writeSync(fd, buf.join("\n") + "\n");
    buf = [];
  };
  const emit = (urls: string[], label: 0 | 1) => {
    for (const url of urls) {
      buf.push(JSON.stringify({ url, label }));
      total++;
      if (buf.length >= 100_000) flush();
    }
  };
  emit(take(phishing, nPhish), 1);
  emit(take(legit, nLegit), 0);
  flush();
  closeSync(fd);
  const mode = BALANCE ? `balanced to ${nPhish}/class` : `imbalanced ${nPhish} phish / ${nLegit} legit`;
  console.log(`  phishing=${phishing.length} legit=${legit.length} -> ${mode}`);
  console.log(`  wrote ${total} rows to ${OUT_FILE}`);
}

main();
