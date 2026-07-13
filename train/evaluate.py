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
# Cibles de précision des modes de protection (réglage popup, décisions 2026-07-08) :
# high = Renforcée (rappel d'abord, précision ≥ 0.97) ; medium = PRECISION_TARGET ;
# low = Réduite PARTAGE le seuil de déploiement — mode « cap seul » : au-dessus de
# 0.99 la sigmoïde sature, une hausse de seuil sacrifie ~32 vrais positifs par FP
# évité SANS retirer les FP saturés (les seuls qui déclenchent l'interstitiel) ;
# c'est le plafond de sévérité de ml-lookalike.ts qui définit le mode, pas le
# seuil. Écrites dans *_meta.json sous `thresholds`.
SEVERITY_TARGET_HIGH = float(os.environ.get("SEVERITY_TARGET_HIGH", "0.97"))
MODEL = os.environ.get("MODEL", "cnn").lower()  # cnn (défaut) | lightgbm | both
CNN_BATCH = int(os.environ.get("CNN_BATCH", "4096"))
# Famille d'artefacts CNN : cnn (hostname, défaut) | cnn_url (CNN URL). La longueur
# d'encodage vient de la méta de la famille (max_url_len), jamais d'une constante.
CNN_PREFIX = os.environ.get("CNN_PREFIX", "cnn")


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
    """Returns (proba, raw margins). The raw margin is the pre-sigmoid logit —
    kept because past the deploy threshold the sigmoid saturates (p≈1.00), so
    only the logit still ranks hits (P4: UI shows a percentile, never raw p)."""
    import lightgbm as lgb
    booster = lgb.Booster(model_file=os.path.join(ART, "model.txt"))
    return booster.predict(X), booster.predict(X, raw_score=True)


def _cnn_session_with_logit(onnx_path):
    """InferenceSession on the deployment graph, with the pre-sigmoid tensor
    appended as an extra output. No new artifact, no second implementation: the
    logit comes from the very graph we ship. Returns (session, has_logit)."""
    import onnxruntime as ort
    try:
        import onnx
        m = onnx.load(onnx_path)
        sigmoids = [n for n in m.graph.node if n.op_type == "Sigmoid"]
        if len(sigmoids) == 1:
            logit_name = sigmoids[0].input[0]
            m.graph.output.append(
                onnx.helper.make_tensor_value_info(logit_name, onnx.TensorProto.FLOAT, None))
            return ort.InferenceSession(m.SerializeToString()), True
        print(f"  ! {len(sigmoids)} noeuds Sigmoid dans le graphe — logits non extraits")
    except Exception as e:  # graceful: percentiles are an optional extra
        print(f"  ! extraction du logit impossible ({e}) — percentiles non écrits")
    return ort.InferenceSession(onnx_path), False


def cnn_proba(X, feature_names, y):
    """CNN hybride: encode URLs (same contract as training) + standardize the 19
    features with the saved stats, then run onnxruntime on the family's ONNX.
    Returns (proba, logits) — logits None if the graph had no lone Sigmoid."""
    from char_encoding import encode_url, MAX_URL_LEN

    meta_path = os.path.join(ART, f"{CNN_PREFIX}_meta.json")
    onnx_path = os.path.join(ART, f"model_{CNN_PREFIX}.onnx")
    if not (os.path.exists(meta_path) and os.path.exists(onnx_path)):
        raise SystemExit(f"  ! CNN artifacts manquants ({CNN_PREFIX}_meta.json / model_{CNN_PREFIX}.onnx) — lancer train_cnn.py")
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
    url_len = int(meta.get("max_url_len", MAX_URL_LEN))
    C = np.empty((n, url_len), dtype=np.int32)
    for i, u in enumerate(urls):
        C[i] = encode_url(u, url_len)

    sess, has_logit = _cnn_session_with_logit(onnx_path)
    proba = np.empty(n, dtype=np.float64)
    logits = np.empty(n, dtype=np.float64) if has_logit else None
    for s in range(0, n, CNN_BATCH):
        e = min(n, s + CNN_BATCH)
        out = sess.run(None, {"char_input": C[s:e], "feat_input": Xs[s:e]})
        proba[s:e] = out[0].reshape(-1)
        if has_logit:
            logits[s:e] = out[1].reshape(-1)
    return proba, logits


# --------------------------------------------------------------------------- #
# Evaluation — same logic for any model; writes ONLY its own files
# --------------------------------------------------------------------------- #
def evaluate_model(name, y, proba, meta_path, pr_curve_path, logits=None):
    auc = roc_auc_score(y, proba)
    print(f"\n=== {name} ===")
    print(f"  test set: n={len(y)}  positives={int(y.sum())}  AUC={auc:.3f}")

    current = json.load(open(meta_path)).get("threshold", 0.5) if os.path.exists(meta_path) else 0.5
    report_at(current, y, proba, "current")

    prec, rec, thr = precision_recall_curve(y, proba)
    prec, rec = prec[:-1], rec[:-1]  # align: len(thr) == len(prec) - 1

    def threshold_at(target):
        """Max-recall threshold at precision >= target, or None if unreachable."""
        okt = prec >= target
        if not okt.any():
            return None
        return float(thr[int(np.argmax(np.where(okt, rec, -1)))])

    ok = prec >= PRECISION_TARGET
    deploy = {"deploy_thr": None, "precision": None, "recall": None, "fpr": None}
    meta_updates = {}
    if ok.any():
        deploy_thr = threshold_at(PRECISION_TARGET)
        m = report_at(deploy_thr, y, proba, f"precision>={PRECISION_TARGET:g}, max recall")
        deploy = {"deploy_thr": deploy_thr, **{k: m[k] for k in ("precision", "recall", "fpr")}}
        meta_updates["threshold"] = deploy_thr
    else:
        print(f"\n  no threshold reaches precision {PRECISION_TARGET:g} on this set")

    # Protection utilisateur (popup, phishguard.severity) : un point de
    # fonctionnement par mode, MÊME cycle de vie que le seuil (recalculé/réécrit
    # à chaque réentraînement — jamais en dur côté TS). medium = le seuil de
    # déploiement ci-dessus ; low (Réduite) = MÊME seuil, le mode n'existe que par
    # le cap de ml-lookalike.ts (cf. commentaire des cibles) ; high (Renforcée)
    # vise le rappel. Un mode inatteignable est OMIS (repli sur `threshold`).
    sev_thresholds = {}
    for mode, target in (("high", SEVERITY_TARGET_HIGH),):
        t = threshold_at(target)
        if t is None:
            print(f"  ! severity {mode}: precision {target:g} inatteignable — mode omis")
            continue
        report_at(t, y, proba, f"severity {mode} (precision>={target:g})")
        sev_thresholds[mode] = t
    if deploy["deploy_thr"] is not None:
        sev_thresholds["medium"] = deploy["deploy_thr"]
        sev_thresholds["low"] = deploy["deploy_thr"]  # cap seul — seuil partagé
    if sev_thresholds:
        meta_updates["thresholds"] = sev_thresholds

    # P4 : percentiles P1..P99 du logit sur les PHISHING du test. Le seul chiffre
    # affichable ("signal plus élevé que N % des hameçonnages connus") — au-delà
    # du seuil la proba sature à ~1.00 et ne classe plus rien. Même cycle de vie
    # que le seuil : recalculé et réécrit ici à chaque réentraînement.
    if logits is not None:
        pcts = np.percentile(np.asarray(logits, dtype=np.float64)[y == 1], np.arange(1, 100))
        meta_updates["logit_percentiles"] = [round(float(v), 6) for v in pcts]

    if meta_updates:
        # evaluate.py is the authority on threshold + percentiles. Read-modify-
        # write so we touch ONLY this model's fields and preserve every other.
        if os.path.exists(meta_path):
            meta = json.load(open(meta_path))
            meta.update(meta_updates)
            with open(meta_path, "w") as f:
                json.dump(meta, f)
            wrote = []
            if "threshold" in meta_updates:
                wrote.append(f"seuil {meta_updates['threshold']:.6f}")
            if "thresholds" in meta_updates:
                sev = meta_updates["thresholds"]
                wrote.append("thresholds {" + ", ".join(f"{k} {v:.4f}" for k, v in sorted(sev.items())) + "}")
            if "logit_percentiles" in meta_updates:
                wrote.append("logit_percentiles (P1..P99)")
            print(f"  => écrit dans {os.path.basename(meta_path)} : {' + '.join(wrote)}")
        else:
            print(f"  ! {os.path.basename(meta_path)} absent — seuil/percentiles non persistés")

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
        proba, raw = lightgbm_proba(X)
        summaries.append(evaluate_model(
            "LightGBM", y, proba,
            os.path.join(ART, "model_meta.json"), os.path.join(ART, "pr_curve.csv"),
            logits=raw))

    if MODEL in ("cnn", "both"):
        proba, logits = cnn_proba(X, feature_names, y)
        name = "CNN hybride" if CNN_PREFIX == "cnn" else f"CNN hybride ({CNN_PREFIX})"
        summaries.append(evaluate_model(
            name, y, proba,
            os.path.join(ART, f"{CNN_PREFIX}_meta.json"),
            os.path.join(ART, f"{CNN_PREFIX}_pr_curve.csv"),
            logits=logits))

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
