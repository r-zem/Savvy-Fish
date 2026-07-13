// Reads a dataset.jsonl ({url,label} per line), produces the feature CSV and the
// bigram feature-assets. CRITICAL for honest evaluation: build the assets from
// the TRAIN legit labels, then REUSE the same assets for the TEST set (set
// ASSETS_IN) — never rebuild them from test data, or the test leaks into the
// features.
//
// Inputs (env, with defaults):
//   DATASET_FILE=train/data/dataset.jsonl
//   FEATURES_OUT=train/data/features.csv
//   ASSETS_OUT=train/artifacts/feature-assets.json   (build assets from this run)
//   ASSETS_IN=<path>                                  (load assets instead; for test)
//
//   npx tsx tools/extract-features.ts

import { readFileSync, writeFileSync, mkdirSync, existsSync, openSync, writeSync, closeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { normalize } from "../core/normalize.js";
import { punycodeToUnicode } from "../core/skeleton.js";
import { FeatureExtractor, FEATURE_NAMES, type FeatureAssets } from "../core/lookalike/features.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DATA = join(ROOT, "train", "data");
const ARTIFACTS = join(ROOT, "train", "artifacts");

const DATASET_FILE = process.env.DATASET_FILE ?? join(DATA, "dataset.jsonl");
const FEATURES_OUT = process.env.FEATURES_OUT ?? join(DATA, "features.csv");
const ASSETS_OUT = process.env.ASSETS_OUT ?? join(ARTIFACTS, "feature-assets.json");
const ASSETS_IN = process.env.ASSETS_IN; // if set, load instead of build

interface Row { url: string; label: 0 | 1; }

// Lines kept as strings, parsed one row at a time per pass: on multi-million-row
// corpora, materializing every Row object at once is what blows the heap.
function readDatasetLines(): string[] {
  return readFileSync(DATASET_FILE, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim());
}

function labelOf(url: string): string {
  return punycodeToUnicode(normalize(url).registrableLabel).toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Build a char-bigram model from the LEGIT labels only. */
function buildAssets(datasetLines: string[]): FeatureAssets {
  const bigrams: Record<string, number> = {};
  let total = 0;
  for (const line of datasetLines) {
    const row = JSON.parse(line) as Row;
    if (row.label !== 0) continue;
    const label = labelOf(row.url);
    for (let i = 0; i < label.length - 1; i++) {
      const bg = label.slice(i, i + 2);
      bigrams[bg] = (bigrams[bg] ?? 0) + 1;
      total++;
    }
  }
  return { bigrams, bigramTotal: total, vocabSize: Object.keys(bigrams).length || 1 };
}

function main(): void {
  const datasetLines = readDatasetLines();

  let assets: FeatureAssets;
  if (ASSETS_IN) {
    assets = JSON.parse(readFileSync(ASSETS_IN, "utf8")) as FeatureAssets;
    console.log(`  reusing assets from ${ASSETS_IN}`);
  } else {
    assets = buildAssets(datasetLines);
    if (!existsSync(ARTIFACTS)) mkdirSync(ARTIFACTS, { recursive: true });
    writeFileSync(ASSETS_OUT, JSON.stringify(assets));
    console.log(`  built assets (${assets.vocabSize} bigrams) -> ${ASSETS_OUT}`);
  }

  // Chunked writes: a single join() over millions of CSV rows would exceed
  // V8's max string length.
  if (!existsSync(dirname(FEATURES_OUT))) mkdirSync(dirname(FEATURES_OUT), { recursive: true });
  const extractor = new FeatureExtractor(assets);
  const fd = openSync(FEATURES_OUT, "w");
  let buf: string[] = [[...FEATURE_NAMES, "label"].join(",")];
  let pos = 0;
  for (const line of datasetLines) {
    const row = JSON.parse(line) as Row;
    if (row.label === 1) pos++;
    const feats = extractor.extract(normalize(row.url)).map((n) => Math.round(n * 1e6) / 1e6);
    buf.push([...feats, row.label].join(","));
    if (buf.length >= 100_000) {
      writeSync(fd, buf.join("\n") + "\n");
      buf = [];
    }
  }
  if (buf.length) writeSync(fd, buf.join("\n") + "\n");
  closeSync(fd);

  console.log(`  ${datasetLines.length} rows (${pos} pos / ${datasetLines.length - pos} neg) -> ${FEATURES_OUT}`);
}

main();
