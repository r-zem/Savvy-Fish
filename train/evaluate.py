#!/usr/bin/env python3
"""Evaluate a trained model on a HELD-OUT test set built from disjoint domains.

This is the number that means something: the model never saw these domains, and
(when you build the blocklist from train only) neither did the blocklist.

It reports the confusion matrix at the current threshold, sweeps thresholds into
a precision-recall curve, and recommends a threshold for a target precision so
you can trade recall against false positives deliberately instead of living with
the arbitrary 0.5.

Two models, STRICTLY SEPARATED — one never writes the other's artifacts:
  - LightGBM  -> reads model.txt        ; writes model_meta.json + pr_curve.csv
  - CNN hybr. -> reads model_cnn.onnx   ; writes cnn_meta.json  + cnn_pr_curve.csv
The CNN also needs the raw URLs (dataset.test.jsonl), encoded with the SAME
contract as training (char_encoding.py), and the 19 features standardized with
the stats saved in cnn_meta.json. Features are NEVER recomputed here.

Usage:
    TEST_CSV=train/data/features.test.csv python3 train/evaluate.py      # CNN (default)
    MODEL=lightgbm python3 train/evaluate.py                             # LightGBM fallback
    MODEL=both python3 train/evaluate.py                                 # both, side by side
    PRECISION_TARGET=0.99 MODEL=both python3 train/evaluate.py
"""
import json
import os
import sys

import numpy as np
from sklearn.metrics import (
    precision_score, recall_score, f1_score, roc_auc_score,
    precision_recall_curve, confusion_matrix,
)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ART = os.path.join(ROOT, "train", "artifacts")
DATA = os.path.join(ROOT, "train", "data")
sys.path.insert(0, os.path.join(ROOT, "train"))  # for char_encoding (CNN path)

TEST_CSV = os.environ.get("TEST_CSV", os.path.join(DATA, "features.test.csv"))
TEST_URLS = os.environ.get("TEST_URLS", os.path.join(DATA, "dataset.test.jsonl"))
PRECISION_TARGET = float(os.environ.get("PRECISION_TARGET", "0.99"))
MODEL = os.environ.get("MODEL", "cnn").lower()  # cnn (défaut) | lightgbm | both
CNN_BATCH = int(os.environ.get("CNN_BATCH", "4096"))


def load_csv(path):
    with open(path) as f:
        header = f.readline().strip().split(",")
    arr = np.loadtxt(path, delimiter=",", skiprows=1)
    return header[:-1], arr[:, :-1], arr[:, -1].astype(int)


def report_at(threshold, y, proba, label):
    pred = (proba >= threshold).astype(int)
    tn, fp, fn, tp = confusion_matrix(y, pred, labels=[0, 1]).ravel()
    prec = precision_score(y, pred, zero_division=0)
    rec = recall_score(y, pred, zero_division=0)
    fpr = fp / max(1, fp + tn)
    print(f"\n  --- threshold {threshold:.3f} ({label}) ---")
    print(f"    TP {tp}  FP {fp}  TN {tn}  FN {fn}")
    print(f"    precision {prec:.3f}   recall {rec:.3f}   F1 {f1_score(y, pred, zero_division=0):.3f}")
    print(f"    false-positive rate {fpr:.3%}")
    return {"precision": prec, "recall": rec, "fpr": fpr, "tp": int(tp), "fp": int(fp)}


# --------------------------------------------------------------------------- #
# Probabilities — one function per model, fully independent
# --------------------------------------------------------------------------- #
def lightgbm_proba(X):
    import lightgbm as lgb
    booster = lgb.Booster(model_file=os.path.join(ART, "model.txt"))
    return booster.predict(X)


def cnn_proba(X, feature_names, y):
    """CNN hybride: encode URLs (same contract as training) + standardize the 19
    features with the saved stats, then run onnxruntime on model_cnn.onnx."""
    import onnxruntime as ort
    from char_encoding import encode_url, MAX_URL_LEN

    meta_path = os.path.join(ART, "cnn_meta.json")
    onnx_path = os.path.join(ART, "model_cnn.onnx")
    if not (os.path.exists(meta_path) and os.path.exists(onnx_path)):
        raise SystemExit("  ! CNN artifacts manquants (cnn_meta.json / model_cnn.onnx) — lancer train_cnn.py")
    meta = json.load(open(meta_path))

    # Feature order MUST match what the CNN was trained on, or standardization
    # and the dense layer silently misalign.
    if list(feature_names) != list(meta["feature_names"]):
        raise SystemExit("  ! ordre des features != cnn_meta.json — désalignement train/serve")

    # Raw URLs aligned line-by-line with the CSV rows; assert via the label.
    urls, ulabels = [], []
    with open(TEST_URLS) as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            urls.append(row["url"])
            ulabels.append(int(row["label"]))
    if len(urls) != len(y):
        raise SystemExit(f"  ! misaligned: {len(urls)} urls vs {len(y)} csv rows")
    if not np.array_equal(np.asarray(ulabels, dtype=int), y):
        raise SystemExit("  ! url/csv label mismatch — fichiers non alignés")

    mean = np.asarray(meta["feat_mean"], dtype=np.float32)
    std = np.asarray(meta["feat_std"], dtype=np.float32)
    Xs = ((X.astype(np.float32) - mean) / std).astype(np.float32)

    n = len(urls)
    C = np.empty((n, MAX_URL_LEN), dtype=np.int32)
    for i, u in enumerate(urls):
        C[i] = encode_url(u)

    sess = ort.InferenceSession(onnx_path)
    proba = np.empty(n, dtype=np.float64)
    for s in range(0, n, CNN_BATCH):
        e = min(n, s + CNN_BATCH)
        out = sess.run(None, {"char_input": C[s:e], "feat_input": Xs[s:e]})[0].reshape(-1)
        proba[s:e] = out
    return proba


# --------------------------------------------------------------------------- #
# Evaluation — same logic for any model; writes ONLY its own files
# --------------------------------------------------------------------------- #
def evaluate_model(name, y, proba, meta_path, pr_curve_path):
    auc = roc_auc_score(y, proba)
    print(f"\n=== {name} ===")
    print(f"  test set: n={len(y)}  positives={int(y.sum())}  AUC={auc:.3f}")

    current = json.load(open(meta_path)).get("threshold", 0.5) if os.path.exists(meta_path) else 0.5
    report_at(current, y, proba, "current")

    prec, rec, thr = precision_recall_curve(y, proba)
    prec, rec = prec[:-1], rec[:-1]  # align: len(thr) == len(prec) - 1
    ok = prec >= PRECISION_TARGET
    deploy = {"deploy_thr": None, "precision": None, "recall": None, "fpr": None}
    if ok.any():
        idx = int(np.argmax(np.where(ok, rec, -1)))  # max recall among precise-enough thresholds
        deploy_thr = float(thr[idx])
        m = report_at(deploy_thr, y, proba, f"precision>={PRECISION_TARGET:g}, max recall")
        deploy = {"deploy_thr": deploy_thr, **{k: m[k] for k in ("precision", "recall", "fpr")}}
        # evaluate.py is the authority on the deploy threshold. Read-modify-write
        # so we touch ONLY this model's threshold and preserve every other field.
        if os.path.exists(meta_path):
            meta = json.load(open(meta_path))
            meta["threshold"] = deploy_thr
            with open(meta_path, "w") as f:
                json.dump(meta, f)
            print(f"  => seuil de déploiement {deploy_thr:.6f} écrit dans {os.path.basename(meta_path)}")
        else:
            print(f"  ! {os.path.basename(meta_path)} absent — seuil non persisté")
    else:
        print(f"\n  no threshold reaches precision {PRECISION_TARGET:g} on this set")

    f1s = 2 * prec * rec / np.clip(prec + rec, 1e-9, None)
    report_at(float(thr[int(np.argmax(f1s))]), y, proba, "max F1")

    with open(pr_curve_path, "w") as f:
        f.write("threshold,precision,recall\n")
        for t, p, r in zip(thr, prec, rec):
            f.write(f"{t:.6f},{p:.6f},{r:.6f}\n")
    print(f"  wrote PR curve -> {os.path.basename(pr_curve_path)}")

    return {"name": name, "auc": auc, **deploy}


def main():
    if MODEL not in ("lightgbm", "cnn", "both"):
        print(f"  ! MODEL inconnu: {MODEL!r} (attendu lightgbm|cnn|both)")
        return 1
    if not os.path.exists(TEST_CSV):
        print(f"  ! test set not found: {TEST_CSV}")
        print("    build it: split-corpus -> ingest(test) -> extract-features(test, ASSETS_IN=...)")
        return 1

    feature_names, X, y = load_csv(TEST_CSV)
    summaries = []

    if MODEL in ("lightgbm", "both"):
        summaries.append(evaluate_model(
            "LightGBM", y, lightgbm_proba(X),
            os.path.join(ART, "model_meta.json"), os.path.join(ART, "pr_curve.csv")))

    if MODEL in ("cnn", "both"):
        summaries.append(evaluate_model(
            "CNN hybride", y, cnn_proba(X, feature_names, y),
            os.path.join(ART, "cnn_meta.json"), os.path.join(ART, "cnn_pr_curve.csv")))

    if len(summaries) > 1:
        print(f"\n=== comparaison (test disjoint, précision >= {PRECISION_TARGET:g}) ===")
        print(f"  {'modèle':<14}{'AUC':>8}{'seuil':>11}{'précision':>11}{'rappel':>9}{'FPR':>9}")
        for s in summaries:
            thr = f"{s['deploy_thr']:.4f}" if s["deploy_thr"] is not None else "—"
            pr = f"{s['precision']:.3f}" if s["precision"] is not None else "—"
            rc = f"{s['recall']:.3f}" if s["recall"] is not None else "—"
            fp = f"{s['fpr']:.2%}" if s["fpr"] is not None else "—"
            print(f"  {s['name']:<14}{s['auc']:>8.3f}{thr:>11}{pr:>11}{rc:>9}{fp:>9}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
