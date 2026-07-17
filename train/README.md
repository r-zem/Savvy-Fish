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

> `train/data/` is mostly **not versioned** in this repo (large derived corpora —
> hundreds of MB, regenerate them yourself following the steps below). The
> exceptions are `phishing.txt`, `tranco.txt`, `blocklist-feed.alive.txt` and
> `feeds-extra/`, kept versioned so the extension build stays reproducible from
> the repo alone (see `store/README.md`).

1. Collect (one entry per line):
   - `train/data/phishing.txt` — sourced from
     [Phishing.Database](https://github.com/Phishing-Database/Phishing.Database)
     (continuously updated aggregated phishing feed), plus manual additions in
     `train/data/feeds-extra/*.txt`.
   - `train/data/legit.txt` — **generated** by `tools/ingest-umbrella.ts` from the
     Cisco Umbrella top-1M (`train/data/cisco-top-1m.csv`, full DNS hostnames WITH
     subdomains) vetted against Tranco (`train/data/tranco.txt`), plus
     `UNION_TRANCO=0.4` (a rank-spread 40% of the Tranco registrables absent from
     Umbrella, added as their `www.` form only). Do NOT use a bare-registrable
     list (Tranco alone) as the legit corpus: with 0% subdomains on the legit
     side the model learns "any subdomain => phishing" and flags ~100% of
     `www.*` in real browsing (measured 2026-07 — see the A/B guard below and
     « Résultats réels » in `CLAUDE.md`).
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

`evaluate.py` writes the chosen thresholds into the meta files itself (deploy
`threshold` at `PRECISION_TARGET`, plus the per-severity `thresholds` — see the
evaluation section below); never set them by hand.

### Why your synthetic 1.0 meant nothing — and this doesn't

The synthetic eval reused one generator for train and test (leakage of
*distribution*) and the known-legit short-circuit covered the brand domains.
This workflow removes both: disjoint domains, blocklist from train only, assets
from train only. The number you get here is the one to trust.

> Add brands to `core/brands.ts` first if you want the model to learn squats of
> more than the seed set — the brand-distance features key off that list. On the
> real feed, many URLs imitate no brand in the list, which caps recall; the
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
| `train/data/phishing.train.txt` | phishing hostnames (Phishing.Database)    | 311 339 |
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
the deploy threshold: it rewrites only its own model's `threshold` in the meta file —
plus, since 2026-07-08, the per-severity operating points `thresholds`
`{low, medium, high}` (user setting « Protection » : high at precision ≥ 0.97,
override with `SEVERITY_TARGET_HIGH` ; medium AND low = the deploy threshold —
the low mode is defined by the engine-side severity cap alone, a threshold raise
in the saturated zone traded ~32 true positives per avoided FP). An unreachable
target is omitted and the engine falls back to `threshold`. Same lifecycle:
NEVER hardcode any of these in TS.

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
> models. Rerun that A/B after EVERY retrain (CLAUDE.md invariant).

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

# URL-level corpus (for the future URL CNN)

A second CNN, trained on **full URLs** (host + path + query), is planned as a
lower-weight corroborative engine next to the domain CNN (which stays the
default and keeps its host-only `mlInputUrl` contract). Everything lives under
`train/data/url/` — the hostname-corpus family above is untouched.

**Phishing side**: `train/data/url/phishing_url.txt` (789k URLs, 75% with a
path, 18.5% with a query; p50=55 / p90=140 / p95=224 chars).

**Legit side**: there is no public "Tranco of URLs", so we build our own from
the **Common Crawl columnar index** — real crawled page URLs, the same
discipline as `ingest-umbrella.ts` one level up. Synthesizing paths onto legit
hostnames is FORBIDDEN (the model would learn the synthesis artifact — same
class of bug as the www./subdomain bias and the proton/P1 incident):

```bash
npm run data:url:purge          # phishing-side registrables -> url/phishing-registrables.txt
python3 train/ingest_cc_urls.py # full crawl scan, ~4-5 h, resumable (see header)
```

**Throttling warning** (hit on 2026-07-09): `data.commoncrawl.org` rate-limits
per IP after ~10 GB at full speed (collapse to ~100 KB/s; DuckDB queries then
look hung). The script measures throughput at startup and refuses to run while
throttled — just re-run the same command later (hours), it resumes shard by
shard. See the script header for the full countermeasure list (speed gate,
watchdog, URL rebuilt from light columns, politeness pause).

**Purge caveat**: the per-shard cache freezes the vetting filter as it was at
scan time. NEVER regenerate `phishing-registrables.txt` mid-ingestion — if the
purge changes, wipe `cc-cache/` and restart for a coherent corpus. The current
purge (built 2026-07-09) still includes the registrables of the since-removed
`compromised_url.csv` feed — a wider purge is only more conservative, fine.

## Validating a finished build (before split/training)

1. **Counts** (`legit_url.meta.json`): `legit_url_txt.count` == `target`
   (3x the http(s) phishing lines); `pool_urls` comfortably above it;
   `pool_domains` in the hundreds of thousands (cap 10 => no site dominates).
2. **Structural balance** (same meta, `legit_url_txt` vs `phishing_httpx`):
   legit `with_path` must NOT be below phishing's (else the model can learn
   "has a path => phishing" — the www.-bias, generalized); `with_query` and
   length percentiles in the same ballpark. Smoke-test reference (2 shards):
   legit 95.8% path / 15.5% query / p50 59 — phishing 75.6% / 18.5% / p50 55.
3. **Eyeball a sample**: `shuf -n 20 train/data/url/legit_url.txt` — real,
   varied pages (deep paths, query URLs, several languages/TLDs), no junk.
4. Only then: grouped split (coordinated with the hostname family), URL-level
   eval bench, training. See CLAUDE.md task 8.

Pipeline (details in the `ingest_cc_urls.py` header): vet registrable ∈ Tranco,
purge every registrable with phishing history (dedicated or compromised — 539k
registrables, of which 5.4k in Tranco), `fetch_status=200`, http(s) only, cap
**10 URLs per eTLD+1 picked pseudo-randomly** (deterministic `hash(url‖seed)` —
reproducible, and no single site dictates what a legit URL looks like), then
trim the shuffled pool to **3× the phishing count**. Outputs:
`legit_url.txt` (the corpus), `legit_url.full.txt` (untrimmed pool),
`legit_url.meta.json` (provenance: crawl id, seed, caps, per-class structural
stats — check path/query/length balance vs phishing there after every rebuild).

## Split + training (URL family)

The grouped split is COORDINATED with the hostname family **by construction**:
the side is a pure function of FNV-1a(registrable, SEED=42) with TEST_PCT=20,
so the same registrable lands on the same side in both families (verified
exhaustively 2026-07-11: 0 conflicts across ~295k shared registrables). Do NOT
change SEED/TEST_PCT for one family only. Non-http(s) feed lines are dropped
(`HTTP_ONLY=1`).

    npm run data:url:split   # -> train/data/url/{phishing_url,legit_url}.{train,test}.txt

Then the whole train+eval pipeline (multi-hour job — run it in a real terminal;
the script picks up `.venv/bin/python3` itself, no activation needed):

    bash train/run-url-train.sh 2>&1 | tee train/run-url-train.log

It reuses the hostname-TRAIN bigram assets (`ASSETS_IN`) for the 19 features,
trains with `ART_PREFIX=cnn_url URL_LEN=256` — a SECOND artifact family
(`model_cnn_url.onnx`, `cnn_url_{model,meta,check_vectors}.json`); the hostname
family (`model_cnn.onnx`, `cnn_*.json`) is untouched — and evaluates with
`CNN_PREFIX=cnn_url` on the disjoint URL test set (writes `threshold`,
`thresholds{low,medium,high}` and `logit_percentiles` into `cnn_url_meta.json`,
same lifecycle as the hostname meta). The encoding length lives in the meta
(`max_url_len`, here 256): consumers read it from there, never a constant.

**Result (2026-07-12, disjoint test of 621 185 URLs, EPOCHS=12):**

| model    | AUC   | threshold | precision | recall    | FPR    |
|----------|-------|-----------|-----------|-----------|--------|
| CNN hostname (ref) | 0.919 | 0.9905 | 0.990 | 0.463 | 0.47 % |
| CNN URL  | **0.996** | 0.9763 | 0.990 | **0.851** | 0.27 % |

Full URLs carry far more lexical signal (phishing-kit paths). Holdout recall
was 0.950 — the honest grouped-split number is 0.851.

**A/B guard (step 6/6 of the runbook, `train/ab_url_guard.py`, GATED — the
URL-family analogue of the www. guard).** It scores the same 20k legit test
hosts under three forms; measured on this train:

- `https://host/` (homepage, what a browser produces): **0/20 000** above the
  deploy threshold — gate passes (fails the build above 0.1%).
- `https://host/about` (banal path): 17/20 000 (0.085%) — fine for a
  corroborative engine.
- `https://host` (NO slash): **99.3% above threshold, p≈1**. Pure feed
  artifact — phishing feeds strip the root slash (192 870 phishing vs 12 legit
  in-corpus), so "no trailing slash" reads as phishing. This form is
  out-of-distribution and must NEVER reach the model: the engine passes the
  navigation URL AS-IS (it always carries at least `/`), never a rebuilt
  `"https://" + hostname` (the domain CNN's mlInputUrl pattern).

Corollary: root pages (`host/`, 0 phishing examples of that form) are a blind
spot of this model — by design the domain CNN + blocklist own the root; this
model's value is deep URLs on compromised, unpopular sites.

The corroborative engine (`core/engines/ml-url.ts`, never-red-alone weight 0.8,
form gate) and the URL-level system bench are wired (2026-07-12): run
`DATASET=train/data/url/dataset.test.jsonl EVAL_LIMIT=10000 npm run eval:system`
(`ML_URL=0` disables the engine for A/B). Measured: system recall on the URL
test 21.2% → **61.5%** with ZERO added red FP (13 → 13); the hostname bench is
bit-identical (the form gate keeps the engine silent on bare hosts). Contract
and numbers: CLAUDE.md « Décisions — CNN URL ».
