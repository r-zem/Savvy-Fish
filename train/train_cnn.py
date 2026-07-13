#!/usr/bin/env python3
"""Train the HYBRID char-CNN + 19-feature model and export it for inference.

A second classifier behind the same `Classifier` interface as LightGBM, NOT a
replacement. It reads two aligned inputs:

  A. the raw URL, as a fixed-length sequence of character indices
     (train/char_encoding.py == core/ml/char-encoding.ts — same encoding both
     sides, proven by test/cnn-encoding.test.ts);
  B. the 19 features computed ONLY in TypeScript (core/lookalike/features.ts),
     read from the features CSV — never recomputed here, so no train/serve skew.

URLs come from a {url,label} JSONL, the 19 features from the parallel features
CSV; they are aligned line-by-line and the alignment is asserted via the label
column. This exploits the natural class imbalance with a class weight (pos_weight)
instead of discarding legit rows.

Outputs (train/artifacts):
  model_cnn.onnx          -> browser inference (onnxruntime-web)
  cnn_model.json          -> pure-TS evaluator (core/ml/cnn-model.ts), zero deps
  cnn_meta.json           -> feature order, standardization stats, arch, threshold
  cnn_check_vectors.json  -> (url, raw features) -> prob, for the TS parity test

After export it ASSERTS PyTorch ~= onnxruntime on the holdout (< 1e-4), exactly
like train.py does for LightGBM/ONNX.

Usage (env):
  TRAIN_URLS=train/data/dataset.train.jsonl  TRAIN_CSV=train/data/features.train.csv \
  EPOCHS=6 BATCH=512 PRECISION_TARGET=0.99  python3 train/train_cnn.py
  SAMPLE=80000  python3 train/train_cnn.py    # quick smoke run on a subsample

Artifact families (URL-level CNN vs the default hostname CNN):
  ART_PREFIX=cnn      -> model_cnn.onnx, cnn_model.json, cnn_meta.json, ... (default)
  ART_PREFIX=cnn_url  -> model_cnn_url.onnx, cnn_url_model.json, ...
  URL_LEN=256         -> encoding length for this family (default MAX_URL_LEN=128);
                         written into the meta (max_url_len) — consumers read it
                         from there, never hardcode it.
"""
import json
import os
import sys
import numpy as np

import torch
import torch.nn as nn
from torch.utils.data import DataLoader, TensorDataset
from sklearn.metrics import roc_auc_score, precision_recall_curve, precision_score, recall_score, f1_score

from char_encoding import encode_url, CHAR_VOCAB, VOCAB_SIZE, MAX_URL_LEN

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "train", "data")
ART = os.path.join(ROOT, "train", "artifacts")

TRAIN_URLS = os.environ.get("TRAIN_URLS", os.path.join(DATA, "dataset.train.jsonl"))
TRAIN_CSV = os.environ.get("TRAIN_CSV", os.path.join(DATA, "features.train.csv"))
EPOCHS = int(os.environ.get("EPOCHS", "6"))
BATCH = int(os.environ.get("BATCH", "512"))
LR = float(os.environ.get("LR", "1e-3"))
VAL_FRAC = float(os.environ.get("VAL_FRAC", "0.05"))
PRECISION_TARGET = float(os.environ.get("PRECISION_TARGET", "0.99"))
SAMPLE = int(os.environ["SAMPLE"]) if os.environ.get("SAMPLE") else None
SEED = int(os.environ.get("SEED", "42"))
ART_PREFIX = os.environ.get("ART_PREFIX", "cnn")
URL_LEN = int(os.environ.get("URL_LEN", str(MAX_URL_LEN)))
INFER_BATCH = int(os.environ.get("INFER_BATCH", "8192"))

# Architecture (kept small + simple so the pure-TS evaluator can mirror it).
EMBED_DIM = 24
# (out_channels, kernel, padding, pool)  pool=1 means no MaxPool after that conv.
CONV_SPEC = [(64, 5, 2, 2), (64, 5, 2, 2), (64, 3, 1, 1)]
FC_HIDDEN = 64
DROPOUT = 0.3

torch.manual_seed(SEED)
np.random.seed(SEED)
torch.set_num_threads(os.cpu_count() or 4)


# --------------------------------------------------------------------------- #
# Data
# --------------------------------------------------------------------------- #
def load_csv_f32(path):
    """Feature CSV -> (header, X float32, y int64). Two-pass manual parser:
    np.loadtxt goes through float64 with a large transient overhead — on the
    multi-million-row URL corpus that alone breaks a 16 GB machine."""
    with open(path) as f:
        header = f.readline().strip().split(",")
        n = sum(1 for line in f if line.strip())
    ncol = len(header)
    X = np.empty((n, ncol - 1), dtype=np.float32)
    y = np.empty(n, dtype=np.int64)
    with open(path) as f:
        f.readline()
        i = 0
        for line in f:
            line = line.strip()
            if not line:
                continue
            parts = line.split(",")
            for j in range(ncol - 1):
                X[i, j] = float(parts[j])
            y[i] = int(float(parts[-1]))
            i += 1
    return header, X, y


def load_aligned(urls_path, csv_path):
    """Read URLs (JSONL) + 19 features (CSV), aligned line-by-line; assert labels match."""
    urls, ulabels = [], []
    with open(urls_path) as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            urls.append(row["url"])
            ulabels.append(int(row["label"]))
    header, X, y = load_csv_f32(csv_path)
    feature_names = header[:-1]

    if len(urls) != len(y):
        raise SystemExit(f"  ! misaligned: {len(urls)} urls vs {len(y)} csv rows")
    ulabels = np.asarray(ulabels, dtype=np.int64)
    if not np.array_equal(ulabels, y):
        n_bad = int((ulabels != y).sum())
        raise SystemExit(f"  ! url/csv label mismatch on {n_bad} rows — files not aligned")
    return feature_names, urls, X, y


def encode_all(urls):
    """All URLs -> uint8 array [N, L] (vocab < 256, so uint8 is exact and compact)."""
    C = np.empty((len(urls), URL_LEN), dtype=np.uint8)
    for i, u in enumerate(urls):
        C[i] = encode_url(u, URL_LEN)
    return C


def predict_proba(model, Cx, Xx, batch=None):
    """Batched sigmoid(model(...)) -> np.float64 [N]. One-shot inference on the
    full val split would materialize an [N, L, E] embedding tensor (gigabytes on
    the URL corpus)."""
    batch = batch or INFER_BATCH
    outs = []
    with torch.no_grad():
        for s in range(0, len(Cx), batch):
            outs.append(torch.sigmoid(model(Cx[s:s + batch], Xx[s:s + batch])))
    return torch.cat(outs).numpy().astype(np.float64)


class CharFeatCNN(nn.Module):
    def __init__(self, n_features):
        super().__init__()
        self.embed = nn.Embedding(VOCAB_SIZE, EMBED_DIM, padding_idx=0)
        convs, pools = [], []
        in_ch = EMBED_DIM
        for out_ch, k, pad, pool in CONV_SPEC:
            convs.append(nn.Conv1d(in_ch, out_ch, kernel_size=k, padding=pad))
            pools.append(pool)
            in_ch = out_ch
        self.convs = nn.ModuleList(convs)
        self.pools = pools
        self.fc1 = nn.Linear(in_ch + n_features, FC_HIDDEN)
        self.drop = nn.Dropout(DROPOUT)
        self.fc2 = nn.Linear(FC_HIDDEN, 1)

    def forward(self, char_input, feat_input):
        x = self.embed(char_input.long())          # [N, L, E]
        x = x.transpose(1, 2)                       # [N, E, L]
        for conv, pool in zip(self.convs, self.pools):
            x = torch.relu(conv(x))
            if pool > 1:
                x = torch.max_pool1d(x, pool)
        x = torch.max(x, dim=2).values              # global max pool -> [N, C]
        h = torch.cat([x, feat_input], dim=1)
        h = self.drop(torch.relu(self.fc1(h)))
        return self.fc2(h).squeeze(1)               # logits [N]


class CNNProb(nn.Module):
    """Export wrapper: same graph but outputs the phishing probability (sigmoid)."""
    def __init__(self, core):
        super().__init__()
        self.core = core

    def forward(self, char_input, feat_input):
        return torch.sigmoid(self.core(char_input, feat_input))


def main():
    feature_names, urls, X, y = load_aligned(TRAIN_URLS, TRAIN_CSV)
    n = len(y)
    if SAMPLE and SAMPLE < n:
        rng = np.random.default_rng(SEED)
        idx = rng.choice(n, SAMPLE, replace=False)
        urls = [urls[i] for i in idx]
        X, y = X[idx], y[idx]
        n = SAMPLE
    n_features = X.shape[1]
    print(f"  loaded n={n}  positives={int(y.sum())}  negatives={int((y == 0).sum())}  features={n_features}")
    print(f"  artifact family: {ART_PREFIX}  url_len={URL_LEN}")

    C = encode_all(urls)

    # Stratified train/val split.
    rng = np.random.default_rng(SEED)
    perm = rng.permutation(n)
    n_val = max(1, int(VAL_FRAC * n))
    val_idx, tr_idx = perm[:n_val], perm[n_val:]

    # Standardize features on the TRAIN portion only (no val leakage). Saved and
    # reapplied identically at inference by the TS / ONNX classifiers.
    mean = X[tr_idx].mean(axis=0)
    std = X[tr_idx].std(axis=0)
    std[std < 1e-6] = 1.0
    Xs = (X - mean) / std

    def tensors(ix):
        # Chars stay uint8 (the forward pass casts per batch): int32 would
        # quadruple the resident size of the char tensor on the URL corpus.
        return (torch.from_numpy(C[ix]),
                torch.from_numpy(Xs[ix].astype(np.float32)),
                torch.from_numpy(y[ix].astype(np.float32)))

    Ctr, Xtr, ytr = tensors(tr_idx)
    Cva, Xva, yva = tensors(val_idx)
    del C  # tensors hold copies; free the full encoding
    train_loader = DataLoader(TensorDataset(Ctr, Xtr, ytr), batch_size=BATCH, shuffle=True)

    # Class weight: upweight the minority (phishing) so imbalance lowers FP
    # without sacrificing recall. pos_weight = #neg / #pos on the train portion.
    n_pos = float((y[tr_idx] == 1).sum())
    n_neg = float((y[tr_idx] == 0).sum())
    pos_weight = torch.tensor([n_neg / max(1.0, n_pos)], dtype=torch.float32)
    print(f"  train={len(tr_idx)} val={len(val_idx)}  pos_weight={pos_weight.item():.3f}")

    model = CharFeatCNN(n_features)
    n_params = sum(p.numel() for p in model.parameters())
    print(f"  model params: {n_params}")
    opt = torch.optim.Adam(model.parameters(), lr=LR)
    loss_fn = nn.BCEWithLogitsLoss(pos_weight=pos_weight)

    best_auc, best_state = -1.0, None
    for ep in range(1, EPOCHS + 1):
        model.train()
        tot = 0.0
        for cb, xb, yb in train_loader:
            opt.zero_grad()
            loss = loss_fn(model(cb, xb), yb)
            loss.backward()
            opt.step()
            tot += loss.item() * len(yb)
        model.eval()
        val_proba = predict_proba(model, Cva, Xva)
        auc = roc_auc_score(yva.numpy(), val_proba)
        print(f"  epoch {ep}/{EPOCHS}  loss={tot / len(tr_idx):.4f}  val_AUC={auc:.4f}")
        if auc > best_auc:
            best_auc = auc
            best_state = {k: v.detach().clone() for k, v in model.state_dict().items()}

    model.load_state_dict(best_state)
    model.eval()
    val_proba = predict_proba(model, Cva, Xva)
    yv = yva.numpy().astype(int)

    # Threshold for PRECISION_TARGET with max recall (evaluate.py is the final
    # authority on the disjoint test, as for LightGBM).
    prec, rec, thr = precision_recall_curve(yv, val_proba)
    prec, rec = prec[:-1], rec[:-1]
    ok = prec >= PRECISION_TARGET
    if ok.any():
        threshold = float(thr[int(np.argmax(np.where(ok, rec, -1)))])
    else:
        threshold = 0.5
    pred = (val_proba >= threshold).astype(int)
    print(f"  holdout: AUC={best_auc:.4f}  threshold={threshold:.4f}  "
          f"precision={precision_score(yv, pred, zero_division=0):.3f}  "
          f"recall={recall_score(yv, pred, zero_division=0):.3f}  "
          f"F1={f1_score(yv, pred, zero_division=0):.3f}")

    os.makedirs(ART, exist_ok=True)

    # --- ONNX export (probability output) ---
    exporter = CNNProb(model).eval()
    char_ex = Ctr[:2].to(torch.int32)  # deployment graph input stays int32
    feat_ex = Xtr[:2]
    onnx_path = os.path.join(ART, f"model_{ART_PREFIX}.onnx")
    torch.onnx.export(
        exporter, (char_ex, feat_ex), onnx_path,
        input_names=["char_input", "feat_input"], output_names=["prob"],
        dynamic_axes={"char_input": {0: "batch"}, "feat_input": {0: "batch"}, "prob": {0: "batch"}},
        opset_version=13, dynamo=False,
    )
    size_kb = os.path.getsize(onnx_path) / 1024
    print(f"  wrote {onnx_path} ({size_kb:.0f} KB)")

    # --- fidelity assert: PyTorch vs onnxruntime on the holdout (< 1e-4) ---
    import onnxruntime as ort
    sess = ort.InferenceSession(onnx_path)
    onnx_proba = np.empty(len(val_idx), dtype=np.float64)
    for s in range(0, len(val_idx), INFER_BATCH):
        e = min(len(val_idx), s + INFER_BATCH)
        onnx_proba[s:e] = sess.run(None, {
            "char_input": Cva[s:e].numpy().astype(np.int32),
            "feat_input": Xva[s:e].numpy().astype(np.float32),
        })[0].reshape(-1)
    max_diff = float(np.max(np.abs(onnx_proba - val_proba)))
    print(f"  PyTorch vs onnxruntime: max prob diff = {max_diff:.2e}")
    assert max_diff < 1e-4, "ONNX export diverges from PyTorch"

    # --- weights for the pure-TS evaluator ---
    sd = model.state_dict()
    cnn_model = {
        "embedding": sd["embed.weight"].tolist(),
        "convs": [
            {"weight": sd[f"convs.{i}.weight"].tolist(), "bias": sd[f"convs.{i}.bias"].tolist()}
            for i in range(len(CONV_SPEC))
        ],
        "fc1": {"weight": sd["fc1.weight"].tolist(), "bias": sd["fc1.bias"].tolist()},
        "fc2": {"weight": sd["fc2.weight"].tolist(), "bias": sd["fc2.bias"].tolist()},
    }
    with open(os.path.join(ART, f"{ART_PREFIX}_model.json"), "w") as f:
        json.dump(cnn_model, f)

    meta = {
        "feature_names": feature_names,
        "n_features": n_features,
        "feat_mean": mean.tolist(),
        "feat_std": std.tolist(),
        "vocab": CHAR_VOCAB,
        "vocab_size": VOCAB_SIZE,
        "max_url_len": URL_LEN,
        "embed_dim": EMBED_DIM,
        "conv_spec": [{"out": o, "k": k, "pad": p, "pool": pl} for (o, k, p, pl) in CONV_SPEC],
        "fc_hidden": FC_HIDDEN,
        "threshold": threshold,
        "val_auc": best_auc,
    }
    with open(os.path.join(ART, f"{ART_PREFIX}_meta.json"), "w") as f:
        json.dump(meta, f)

    # --- check vectors for the TS parity test: RAW features + url -> prob ---
    k = min(20, len(val_idx))
    checks = [{"url": urls[val_idx[i]], "x": X[val_idx[i]].tolist(), "p": float(val_proba[i])}
              for i in range(k)]
    with open(os.path.join(ART, f"{ART_PREFIX}_check_vectors.json"), "w") as f:
        json.dump(checks, f)

    print(f"  wrote artifacts to {ART}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
