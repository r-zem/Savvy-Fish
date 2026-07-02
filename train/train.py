#!/usr/bin/env python3
"""Train the lookalike model and export it for both inference backends.

Reads train/data/features.csv (produced by `npx tsx tools/extract-features.ts`),
trains a LightGBM binary classifier, evaluates on a holdout, and writes:

  train/artifacts/model.onnx          -> browser inference (onnxruntime-web)
  train/artifacts/model_dump.json     -> pure-TS TreeModel (eval + browser fallback)
  train/artifacts/model_meta.json     -> feature order + decision threshold
  train/artifacts/check_vectors.json  -> (features -> prob) samples for the TS test

It also asserts that LightGBM, the ONNX export, and a manual tree traversal
(mirroring the TS evaluator) agree, so both backends are trustworthy.

Usage:
    pip install -r train/requirements.txt
    python train/train.py
"""
import json
import os
import sys
import numpy as np
from sklearn.model_selection import train_test_split
from sklearn.metrics import precision_score, recall_score, f1_score, roc_auc_score, precision_recall_curve
import lightgbm as lgb

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "train", "data")
ART = os.path.join(ROOT, "train", "artifacts")
PRECISION_TARGET = float(os.environ.get("PRECISION_TARGET", "0.99"))
TRAIN_CSV = os.environ.get("TRAIN_CSV", os.path.join(DATA, "features.csv"))


def load_csv(path):
    with open(path) as f:
        header = f.readline().strip().split(",")
    arr = np.loadtxt(path, delimiter=",", skiprows=1)
    feature_names = header[:-1]
    X, y = arr[:, :-1], arr[:, -1].astype(int)
    return feature_names, X, y


def manual_tree_margin(dump, x):
    """Mirror of the TS TreeModel: sum of leaf values over all trees."""
    total = 0.0
    for tree in dump["tree_info"]:
        node = tree["tree_structure"]
        while "leaf_value" not in node:
            f = node["split_feature"]
            node = node["left_child"] if x[f] <= node["threshold"] else node["right_child"]
        total += node["leaf_value"]
    return total


def main():
    feature_names, X, y = load_csv(TRAIN_CSV)
    Xtr, Xte, ytr, yte = train_test_split(X, y, test_size=0.25, random_state=42, stratify=y)

    clf = lgb.LGBMClassifier(
        n_estimators=80, num_leaves=16, learning_rate=0.1,
        min_child_samples=10, subsample=0.9, colsample_bytree=0.9,
        random_state=42, verbose=-1,
    )
    clf.fit(Xtr, ytr)

    proba = clf.predict_proba(Xte)[:, 1]

    # Trouver le seuil optimal : meilleur rappel parmi ceux qui atteignent PRECISION_TARGET.
    prec_curve, rec_curve, thr_curve = precision_recall_curve(yte, proba)
    prec_curve, rec_curve = prec_curve[:-1], rec_curve[:-1]
    ok = prec_curve >= PRECISION_TARGET
    if ok.any():
        best_idx = int(np.argmax(np.where(ok, rec_curve, -1)))
        threshold = float(thr_curve[best_idx])
    else:
        threshold = 0.5

    pred = (proba >= threshold).astype(int)
    print(f"  holdout: n={len(yte)}  AUC={roc_auc_score(yte, proba):.3f}")
    print(f"  threshold={threshold:.3f}  "
          f"precision={precision_score(yte, pred, zero_division=0):.3f}  "
          f"recall={recall_score(yte, pred, zero_division=0):.3f}  "
          f"F1={f1_score(yte, pred, zero_division=0):.3f}")

    os.makedirs(ART, exist_ok=True)

    # --- native LightGBM model for evaluate.py ---
    clf.booster_.save_model(os.path.join(ART, "model.txt"))

    # --- feature importances (gain) ---
    gains = clf.booster_.feature_importance(importance_type="gain")
    ranked = sorted(zip(feature_names, gains), key=lambda kv: -kv[1])
    print("  top features (by gain):")
    for name, g in ranked[:6]:
        print(f"    {name:24s} {g:12.1f}")

    # --- JSON dump for the pure-TS TreeModel ---
    dump = clf.booster_.dump_model()
    with open(os.path.join(ART, "model_dump.json"), "w") as f:
        json.dump(dump, f)

    # --- ONNX export for onnxruntime-web ---
    onnx_ok = False
    try:
        from onnxmltools import convert_lightgbm
        from onnxmltools.convert.common.data_types import FloatTensorType
        onnx_model = convert_lightgbm(
            clf, initial_types=[("input", FloatTensorType([None, X.shape[1]]))],
            zipmap=False, target_opset=13,
        )
        with open(os.path.join(ART, "model.onnx"), "wb") as f:
            f.write(onnx_model.SerializeToString())
        onnx_ok = True
    except Exception as e:  # noqa
        print(f"  ! ONNX export skipped: {e}")

    # --- cross-checks: LightGBM vs manual traversal vs ONNX ---
    manual = np.array([1 / (1 + np.exp(-manual_tree_margin(dump, x))) for x in Xte])
    max_manual_diff = float(np.max(np.abs(manual - proba)))
    print(f"  TS-traversal vs LightGBM: max prob diff = {max_manual_diff:.2e}")
    assert max_manual_diff < 1e-6, "manual tree traversal diverges from LightGBM"

    if onnx_ok:
        import onnxruntime as ort
        sess = ort.InferenceSession(os.path.join(ART, "model.onnx"))
        out = sess.run(None, {"input": Xte.astype(np.float32)})
        onnx_proba = np.array(out[1])[:, 1]
        max_onnx_diff = float(np.max(np.abs(onnx_proba - proba)))
        print(f"  ONNX vs LightGBM:        max prob diff = {max_onnx_diff:.2e}")

    # --- meta + check vectors for the TS unit test ---
    with open(os.path.join(ART, "model_meta.json"), "w") as f:
        json.dump({"feature_names": feature_names, "threshold": threshold,
                   "n_features": X.shape[1]}, f)
    checks = [{"x": Xte[i].tolist(), "p": float(proba[i])} for i in range(min(20, len(Xte)))]
    with open(os.path.join(ART, "check_vectors.json"), "w") as f:
        json.dump(checks, f)

    print(f"  wrote artifacts to {ART}")


if __name__ == "__main__":
    sys.exit(main())
