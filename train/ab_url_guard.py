#!/usr/bin/env python3
"""A/B guard for the URL CNN — run after EVERY retrain of the cnn_url family
(step 6/6 of run-url-train.sh), the URL-family analogue of the www. guard.

Scores three synthetic FORMS of the same legit test hosts:

  https://host/       homepage form — what a browser actually produces. GATED:
                      must stay under the deploy threshold (~0 crossings), or
                      every legit homepage visit would light up the engine.
  https://host/about  banal path — reported (corroborative engine, small % ok).
  https://host        bare, no slash — OOD feed artifact (phishing feeds strip
                      the root slash: 192 870 phishing vs 12 legit in-corpus,
                      measured 2026-07-12 with p~=1 on 99.3% of legit hosts).
                      Reported to document that this form must NEVER reach the
                      model: the engine passes the navigation URL AS-IS, never
                      a rebuilt "https://"+hostname (mlInputUrl-style).

Inputs: the jsonl + features CSV built by run-url-train.sh step 6 — three
equal blocks in the order above, features from extract-features.ts as always.
"""
import json
import os
import sys

import numpy as np
import onnxruntime as ort

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "train"))
from char_encoding import encode_url  # noqa: E402

AB_JSONL = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "train/data/url/ab_dataset.jsonl")
AB_CSV = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, "train/data/url/ab_features.csv")
GATE_PCT = float(os.environ.get("GATE_PCT", "0.1"))  # max % of homepages >= threshold

meta = json.load(open(os.path.join(ROOT, "train/artifacts/cnn_url_meta.json")))
L = int(meta["max_url_len"])
thr = float(meta["threshold"])
mean = np.asarray(meta["feat_mean"], dtype=np.float32)
std = np.asarray(meta["feat_std"], dtype=np.float32)

urls = [json.loads(l)["url"] for l in open(AB_JSONL) if l.strip()]
arr = np.loadtxt(AB_CSV, delimiter=",", skiprows=1)
X = ((arr[:, :-1].astype(np.float32) - mean) / std).astype(np.float32)
n = len(urls)
if n != len(X) or n % 3 != 0:
    raise SystemExit(f"  ! attendu 3 blocs égaux alignés jsonl/csv (n={n}, csv={len(X)})")
third = n // 3

C = np.empty((n, L), dtype=np.int32)
for i, u in enumerate(urls):
    C[i] = encode_url(u, L)
sess = ort.InferenceSession(os.path.join(ROOT, "train/artifacts/model_cnn_url.onnx"))
proba = np.empty(n)
for s in range(0, n, 4096):
    e = min(n, s + 4096)
    proba[s:e] = sess.run(None, {"char_input": C[s:e], "feat_input": X[s:e]})[0].reshape(-1)

names = ["https://host/ (homepage, GATE)", "https://host/about (banal)", "https://host (nu, OOD doc)"]
rates = []
for k, name in enumerate(names):
    p = proba[k * third:(k + 1) * third]
    r = float((p >= thr).mean())
    rates.append(r)
    print(f"  {name:<32} >= seuil({thr:.3f}): {int((p >= thr).sum())}/{third} ({r:.3%})  median={np.median(p):.4f}")

if rates[0] * 100 > GATE_PCT:
    print(f"  !! GATE: {rates[0]:.3%} des homepages légitimes >= seuil (max {GATE_PCT}%) — modèle NON déployable tel quel")
    sys.exit(1)
print("  A/B guard OK — la forme homepage reste sous le seuil")
