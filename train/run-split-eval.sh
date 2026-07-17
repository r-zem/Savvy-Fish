#!/usr/bin/env bash
# Leak-free evaluation workflow on a real corpus.
#
# Prereqs: put your raw lists in train/data/
#   train/data/phishing.txt   (phishing URLs, see train/README.md for the source)
#   train/data/legit.txt      (legit domains, e.g. Tranco top list)
#
# Run from the project root:
#   bash train/run-split-eval.sh
#
# Tunables: TEST_PCT (default 20), MAX_PER_CLASS, PRECISION_TARGET (default 0.99)
set -euo pipefail
cd "$(dirname "$0")/.."

MAX="${MAX_PER_CLASS:-}"
[ -n "$MAX" ] && export MAX_PER_CLASS="$MAX"

echo "==> 1/6  grouped split (by registrable domain, no leakage)"
npx tsx tools/split-corpus.ts

echo "==> 2/6  TRAIN dataset + features (build bigram assets)"
PHISHING_FILE=train/data/phishing.train.txt LEGIT_FILE=train/data/legit.train.txt \
  OUT_FILE=train/data/dataset.train.jsonl npx tsx tools/ingest-corpus.ts
DATASET_FILE=train/data/dataset.train.jsonl FEATURES_OUT=train/data/features.train.csv \
  ASSETS_OUT=train/artifacts/feature-assets.json npx tsx tools/extract-features.ts

echo "==> 3/6  train LightGBM on TRAIN only"
TRAIN_CSV=train/data/features.train.csv python3 train/train.py

echo "==> 4/6  build blocklist from TRAIN phishing only (so test isn't memorized)"
FEED_FILE=train/data/phishing.train.txt npx tsx tools/build-blocklist.ts

echo "==> 5/6  TEST dataset + features (REUSE train assets, no leak)"
PHISHING_FILE=train/data/phishing.test.txt LEGIT_FILE=train/data/legit.test.txt \
  OUT_FILE=train/data/dataset.test.jsonl npx tsx tools/ingest-corpus.ts
DATASET_FILE=train/data/dataset.test.jsonl FEATURES_OUT=train/data/features.test.csv \
  ASSETS_IN=train/artifacts/feature-assets.json npx tsx tools/extract-features.ts

echo "==> 6/6  evaluate model on the disjoint TEST set"
MODEL=both TEST_CSV=train/data/features.test.csv python3 train/evaluate.py

echo "done. The threshold report above is your real number — not the synthetic 1.0."
