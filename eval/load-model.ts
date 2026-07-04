import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { TreeModel, type Classifier } from "../core/ml/tree-model.js";
import { CnnModel, type CnnWeightsJson, type CnnMetaJson } from "../core/ml/cnn-model.js";
import { FeatureExtractor, type FeatureAssets } from "../core/lookalike/features.js";

const ART = join(dirname(fileURLToPath(import.meta.url)), "..", "train", "artifacts");

export type ModelKind = "lightgbm" | "cnn";

export interface LoadedModel {
  extractor: FeatureExtractor;
  classifier: Classifier;
  threshold: number;
  kind: ModelKind;
}

/**
 * Load a trained model for the eval (and as the browser's no-native-deps
 * fallback). Two backends behind the same `Classifier` interface, selected by
 * `kind` (defaults to env ML_MODEL, else cnn — the only viable backend on the
 * realistic corpus, AUC 0.919 vs LightGBM's 0.720; LightGBM stays as an
 * explicit opt-in fallback):
 *   - "cnn":      hybrid char-CNN -> pure-TS CnnModel (uses the url + 19 features).
 *   - "lightgbm": LightGBM JSON dump -> pure-TS TreeModel (url ignored).
 * Both share the SAME bigram feature assets / FeatureExtractor (features are
 * computed in TS only — no train/serve skew). Returns null if the requested
 * model hasn't been trained yet.
 */
export function loadModel(kind?: ModelKind): LoadedModel | null {
  const k: ModelKind = kind ?? ((process.env.ML_MODEL as ModelKind) || "cnn");
  const assetsPath = join(ART, "feature-assets.json");
  if (!existsSync(assetsPath)) return null;
  const assets = JSON.parse(readFileSync(assetsPath, "utf8")) as FeatureAssets;
  const extractor = new FeatureExtractor(assets);

  if (k === "cnn") {
    const modelPath = join(ART, "cnn_model.json");
    const metaPath = join(ART, "cnn_meta.json");
    if (!existsSync(modelPath) || !existsSync(metaPath)) return null;
    const weights = JSON.parse(readFileSync(modelPath, "utf8")) as CnnWeightsJson;
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as CnnMetaJson;
    return {
      extractor,
      classifier: CnnModel.fromArtifacts(weights, meta),
      threshold: meta.threshold ?? 0.5,
      kind: k,
    };
  }

  const dumpPath = join(ART, "model_dump.json");
  const metaPath = join(ART, "model_meta.json");
  if (!existsSync(dumpPath)) return null;
  const dump = JSON.parse(readFileSync(dumpPath, "utf8"));
  const threshold = existsSync(metaPath)
    ? (JSON.parse(readFileSync(metaPath, "utf8")).threshold ?? 0.5)
    : 0.5;

  return {
    extractor,
    classifier: TreeModel.fromDump(dump),
    threshold,
    kind: "lightgbm",
  };
}
