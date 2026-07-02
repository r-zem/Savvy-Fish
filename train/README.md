# Training the ML lookalike model (Phase 4)

The model is a LightGBM binary classifier. Features are computed **only in
TypeScript** (`core/lookalike/features.ts`), used both to build the training CSV
and at inference — so there is no train/serve skew. Python only trains on the CSV.

## Pipeline

```
dataset.jsonl ──(tools/extract-features.ts)──► features.csv + feature-assets.json
features.csv  ──(train/train.py)──────────────► model.onnx + model_dump.json + meta
```

## Quick path (synthetic, fully offline)

```bash
npm run data:prepare          # gen-dataset.ts -> dataset.jsonl -> features.csv
pip install -r train/requirements.txt
python train/train.py         # -> train/artifacts/*
npm run eval                  # the ML engine now runs in the bench
```

## Real path — leak-free evaluation on a big corpus (recommended)

Synthetic data only validates the plumbing; real accuracy needs real data **and**
an honest split. The trap: splitting by URL leaks, because the blocklist
(host-level keys) and the ML (near-identical domain features) would see a test
domain during training. So we split by **registrable domain** — every URL of a
domain goes to one side only.

1. Collect (one entry per line):
   - `train/data/phishing.txt` — PhishTank (`online-valid.csv`) / OpenPhish.
   - `train/data/legit.txt` — **generated** by `tools/ingest-umbrella.ts` from the
     Cisco Umbrella top-1M (`train/data/cisco-top-1m.csv`, full DNS hostnames WITH
     subdomains) vetted against Tranco (`train/data/tranco.txt`), plus
     `UNION_TRANCO=0.4` (a rank-spread 40% of the Tranco registrables absent from
     Umbrella, added as their `www.` form only). Do NOT use a bare-registrable
     list (Tranco alone) as the legit corpus: with 0% subdomains on the legit
     side the model learns "any subdomain => phishing" and flags ~100% of
     `www.*` in real browsing (see remarques.md, remarque majeure 3).
     ```bash
     UNION_TRANCO=0.4 npx tsx tools/ingest-umbrella.ts
     ```
2. Run the whole leak-free workflow:
   ```bash
   pip install -r train/requirements.txt
   PRECISION_TARGET=0.99 bash train/run-split-eval.sh
   ```
   This splits by domain, trains on train only, builds the blocklist from train
   phishing only, builds the test features by **reusing the train bigram
   assets**, and evaluates on the disjoint test set.

### Reading the output

`train/train.py` prints the holdout metrics **and the top features by gain** —
use that to decide what to add. `train/evaluate.py` prints, on the held-out
test set: the confusion matrix at the current threshold, a threshold that hits
your `PRECISION_TARGET` with maximum recall, and the max-F1 threshold. It writes
`train/artifacts/pr_curve.csv` for plotting.

Pick a threshold from that report (favour precision so you rarely block a legit
site), then set it in `train/artifacts/model_meta.json` and as the
`MlLookalikeEngine` threshold.

### Why your synthetic 1.0 meant nothing — and this doesn't

The synthetic eval reused one generator for train and test (leakage of
*distribution*) and the known-legit short-circuit covered the brand domains.
This workflow removes both: disjoint domains, blocklist from train only, assets
from train only. The number you get here is the one to trust.

> Add brands to `core/brands.ts` first if you want the model to learn squats of
> more than the seed set — the brand-distance features key off that list. On real
> PhishTank data, many URLs imitate no brand in the list, which caps recall; the
> feature-importance output tells you whether brand features or naturalness
> features are carrying the model.

## Two inference backends, one model

- **Browser**: `model.onnx` via `onnxruntime-web`
  (`platform/shared/onnx-classifier.ts`).
- **Eval / fallback**: `model_dump.json` via the pure-TS `TreeModel`
  (`core/ml/tree-model.ts`) — zero native deps.

`train.py` asserts that LightGBM, the ONNX export, and the TS-style tree
traversal all agree on the holdout, so both backends are faithful to the trained
model.

---

# Training the hybrid char-CNN

A **second** model behind the same `Classifier` interface — NOT a replacement for
LightGBM. It reads the raw URL character-by-character **and** the same 19 TS
features, to catch lexical signal the aggregate features miss. Same dual backend
(`model_cnn.onnx` for the browser, a pure-TS `CnnModel` for the eval/fallback),
same anti-skew discipline. The character encoding lives in **one** place
(`core/ml/char-encoding.ts` ≡ `train/char_encoding.py`, proven equal by
`test/cnn-encoding.test.ts`).

## One-time setup (extra deps for the CNN)

The CNN needs PyTorch + onnxscript on top of `requirements.txt`:

```bash
python3 -m venv .venv          # if not already done
source .venv/bin/activate
pip install -r train/requirements.txt
pip install torch --index-url https://download.pytorch.org/whl/cpu   # CPU-only (~190 MB)
pip install onnxscript                                               # torch>=2.9 ONNX export
```

## Data sources

The CNN trains on the **TRAIN split** already produced by `split-corpus.ts`
(grouped by registrable domain, so it is disjoint from the test set):

| file                            | content                                   | rows    |
|---------------------------------|-------------------------------------------|---------|
| `train/data/phishing.train.txt` | phishing hostnames (PhishTank)            | 311 339 |
| `train/data/legit.train.txt`    | legit hostnames (Umbrella + union Tranco) | 557 259 |
| `train/artifacts/feature-assets.json` | bigram assets — **reused, not rebuilt** | — |

→ ~869k URLs, **imbalanced** (~1.79 legit : 1 phishing; `pos_weight` is computed
by the script) — exploited with class weights instead of discarding legit. The
disjoint **test** set
(`features.test.csv` + `dataset.test.jsonl`) is never touched here; it is used by
`evaluate.py` for the real recall@precision number.

Reusing the existing `feature-assets.json` (via `ASSETS_IN`) is what keeps the
`bigram_loglik` feature identical to LightGBM and to inference — do not rebuild it.

## Run it (3 steps)

```bash
source .venv/bin/activate

# 1) Build the IMBALANCED training set (all phishing.train + all legit.train)
BALANCE=0 \
  PHISHING_FILE=train/data/phishing.train.txt \
  LEGIT_FILE=train/data/legit.train.txt \
  OUT_FILE=train/data/dataset.train.full.jsonl \
  npx tsx tools/ingest-corpus.ts

# 2) Extract the 19 features (REUSE the train assets -> no leak, no skew)
DATASET_FILE=train/data/dataset.train.full.jsonl \
  FEATURES_OUT=train/data/features.train.full.csv \
  ASSETS_IN=train/artifacts/feature-assets.json \
  npx tsx tools/extract-features.ts

# 3) Train the CNN (URLs + features aligned line-by-line)
TRAIN_URLS=train/data/dataset.train.full.jsonl \
  TRAIN_CSV=train/data/features.train.full.csv \
  python3 train/train_cnn.py
```

Step 3 takes **~10 min on CPU** for the full ~869k-URL imbalanced run (6 epochs,
`pos_weight=1.79`). Tunables: `EPOCHS` (default 6), `BATCH` (default 512), `LR`,
`PRECISION_TARGET`. Use **`EPOCHS=12`** (the retained setting): val_AUC plateaus
around epoch 11, and on the disjoint test it buys +4.9 pts of recall over the
6-epoch default. Pushing beyond 12 gains nothing.

> **The three env vars in step 3 are required.** Plain `python3 train/train_cnn.py`
> falls back to `dataset.train.jsonl` + `features.train.csv` — the old *balanced*
> set (622k), not the imbalanced one. Pass the `.full` files for the intended run.

**Smoke test first** (a few minutes — validates the whole pipeline before the long
run) by adding `SAMPLE=80000`:

```bash
TRAIN_URLS=train/data/dataset.train.full.jsonl \
  TRAIN_CSV=train/data/features.train.full.csv \
  SAMPLE=80000 EPOCHS=3 python3 train/train_cnn.py
```

## Outputs

Written to `train/artifacts/`:

- `model_cnn.onnx` — browser backend (onnxruntime-web), ~190 KB.
- `cnn_model.json` — weights for the pure-TS `CnnModel` (eval / fallback).
- `cnn_meta.json` — feature order, standardization mean/std, vocab, architecture,
  threshold.
- `cnn_check_vectors.json` — (url, features) → prob, for `test/cnn-model.test.ts`.

`train_cnn.py` prints holdout AUC + metrics and **asserts PyTorch ≈ onnxruntime
< 1e-4** on the holdout (real run: 1.01e-6) — the CNN analogue of the LightGBM
cross-check above.

## Evaluate it against LightGBM (the decisive number)

`evaluate.py` is model-aware and keeps the two models **strictly separate** —
neither writes the other's artifacts:

| `MODEL=`   | reads            | writes                              |
|------------|------------------|-------------------------------------|
| `lightgbm` | `model.txt`      | `model_meta.json`, `pr_curve.csv`   |
| `cnn`      | `model_cnn.onnx` | `cnn_meta.json`, `cnn_pr_curve.csv` |
| `both`     | both             | both, plus a side-by-side table     |

```bash
MODEL=both PRECISION_TARGET=0.99 python3 train/evaluate.py
```

For the CNN it loads the raw URLs (`dataset.test.jsonl`, override with `TEST_URLS`),
encodes them with `char_encoding.py`, standardizes the 19 features with the stats in
`cnn_meta.json`, and runs onnxruntime in batches. `evaluate.py` is the authority on
the deploy threshold: it rewrites only its own model's `threshold` in the meta file.

**Result on the disjoint test (160 434 URLs), at precision ≥ 0.99**
(realistic corpus: Umbrella hostnames + Tranco-www union, 2026-07-02):

| model      | AUC   | threshold | precision | recall    | FPR    |
|------------|-------|-----------|-----------|-----------|--------|
| LightGBM   | 0.720 | 0.9442    | 0.990     | 0.047     | 0.05 % |
| CNN hybrid (`EPOCHS=12`) | 0.919 | 0.9905 | 0.990 | **0.463** | 0.47 % |

> Earlier reports showed AUC 0.936 / 0.964 and recalls of 0.765 / 0.814. Those
> numbers were an artifact of the bare-registrable Tranco corpus (0% of legit
> examples had a subdomain vs 68% of phishing, so subdomain_depth alone did the
> separating — and would have flagged ~100% of real `www.*` browsing). The
> numbers above are the honest ones, guarded by an A/B check: prefixing `www.`
> to bare legit test domains crosses the deploy threshold **0 times** on both
> models (details in remarques.md).

On this realistic distribution the 19 aggregate features no longer separate
(legit CDN/telemetry hostnames have the same *shape* as phishing), so
**LightGBM collapses and the CNN is the only viable ML backend** — it still
reads the actual characters (`model_cnn.onnx` is 188 KB, ~48k params). Combined
system (`eval:system`, ML_MODEL=cnn): precision 0.982 / recall 46.7% /
FPR 0.9%.

Run it inside the full combined system with `ML_MODEL=lightgbm|cnn` (see the repo
README and `tools/eval-system.ts`; the pure-TS `CnnModel` is ~17 ms/URL, so use
`EVAL_LIMIT` to subsample — `evaluate.py`/onnxruntime stays the authority on the
full-test number).
