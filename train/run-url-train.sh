#!/usr/bin/env bash
# Train + evaluate the URL-level CNN (artifact family cnn_url_*, L=256) on the
# grouped URL split produced by `npm run data:url:split`. The hostname CNN and
# its artifacts (model_cnn.onnx, cnn_*.json) are NOT touched.
#
# Prereqs:
#   - train/data/url/{phishing_url,legit_url}.{train,test}.txt  (data:url:split)
#   - train/artifacts/feature-assets.json  (hostname-TRAIN bigram assets, REUSED
#     — same assets as inference, and no test leak)
#   - torch + onnxscript in .venv (see train/README.md) — the script uses
#     .venv/bin/python3 directly, no activation needed
#
# Run from the project root, in YOUR terminal (multi-hour job):
#   bash train/run-url-train.sh 2>&1 | tee train/run-url-train.log
#
# Tunables: EPOCHS (default 12), PRECISION_TARGET (default 0.99)
set -euo pipefail
cd "$(dirname "$0")/.."

PY="${PYTHON:-}"
if [ -z "$PY" ]; then
  if [ -x .venv/bin/python3 ]; then PY=.venv/bin/python3; else PY=python3; fi
fi
"$PY" -c "import torch" 2>/dev/null || {
  echo "! torch introuvable pour $PY — installer dans .venv (train/README.md)"; exit 1; }

export PYTHONUNBUFFERED=1   # sinon, à travers un pipe (tee), les prints python restent en tampon
EPOCHS="${EPOCHS:-12}"
URL_DATA=train/data/url

echo "==> 1/6  TRAIN dataset (imbalanced, urls+labels jsonl)"
BALANCE=0 PHISHING_FILE=$URL_DATA/phishing_url.train.txt \
  LEGIT_FILE=$URL_DATA/legit_url.train.txt \
  OUT_FILE=$URL_DATA/dataset.train.full.jsonl npx tsx tools/ingest-corpus.ts

echo "==> 2/6  TRAIN features (REUSE hostname-train assets — no rebuild)"
DATASET_FILE=$URL_DATA/dataset.train.full.jsonl \
  FEATURES_OUT=$URL_DATA/features.train.full.csv \
  ASSETS_IN=train/artifacts/feature-assets.json npx tsx tools/extract-features.ts

echo "==> 3/6  train the URL CNN (cnn_url_*, L=256, EPOCHS=$EPOCHS)"
TRAIN_URLS=$URL_DATA/dataset.train.full.jsonl \
  TRAIN_CSV=$URL_DATA/features.train.full.csv \
  ART_PREFIX=cnn_url URL_LEN=256 EPOCHS="$EPOCHS" "$PY" train/train_cnn.py

echo "==> 4/6  TEST dataset + features (same assets, disjoint registrables)"
BALANCE=0 PHISHING_FILE=$URL_DATA/phishing_url.test.txt \
  LEGIT_FILE=$URL_DATA/legit_url.test.txt \
  OUT_FILE=$URL_DATA/dataset.test.jsonl npx tsx tools/ingest-corpus.ts
DATASET_FILE=$URL_DATA/dataset.test.jsonl \
  FEATURES_OUT=$URL_DATA/features.test.csv \
  ASSETS_IN=train/artifacts/feature-assets.json npx tsx tools/extract-features.ts

echo "==> 5/6  evaluate on the disjoint URL test set (writes threshold +"
echo "         thresholds{low,medium,high} + logit_percentiles into cnn_url_meta.json)"
MODEL=cnn CNN_PREFIX=cnn_url TEST_CSV=$URL_DATA/features.test.csv \
  TEST_URLS=$URL_DATA/dataset.test.jsonl "$PY" train/evaluate.py

echo "==> 6/6  A/B guard: homepage / banal path / bare-host forms (legit test hosts)"
awk -F/ '{h=tolower($3); sub(/:.*/,"",h); if (h != "") print h}' $URL_DATA/legit_url.test.txt \
  | sort -u | shuf --random-source=<(yes 42) -n 20000 > $URL_DATA/ab_hosts.txt
awk '{printf "{\"url\":\"https://%s/\",\"label\":0}\n", $0}'      $URL_DATA/ab_hosts.txt >  $URL_DATA/ab_dataset.jsonl
awk '{printf "{\"url\":\"https://%s/about\",\"label\":0}\n", $0}' $URL_DATA/ab_hosts.txt >> $URL_DATA/ab_dataset.jsonl
awk '{printf "{\"url\":\"https://%s\",\"label\":0}\n", $0}'       $URL_DATA/ab_hosts.txt >> $URL_DATA/ab_dataset.jsonl
DATASET_FILE=$URL_DATA/ab_dataset.jsonl FEATURES_OUT=$URL_DATA/ab_features.csv \
  ASSETS_IN=train/artifacts/feature-assets.json npx tsx tools/extract-features.ts
"$PY" train/ab_url_guard.py $URL_DATA/ab_dataset.jsonl $URL_DATA/ab_features.csv

echo "done. cnn_url_* artifacts in train/artifacts/ — the hostname family is untouched."
