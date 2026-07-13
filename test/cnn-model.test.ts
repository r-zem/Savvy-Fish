import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { CnnModel, type CnnMetaJson } from "../core/ml/cnn-model.js";

const ART = join(dirname(fileURLToPath(import.meta.url)), "..", "train", "artifacts");

// Cross-validates the pure-TS CnnModel against the probabilities PyTorch produced
// at training time — the CNN analogue of the TreeModel-vs-LightGBM parity test.
// Skips gracefully if the CNN hasn't been trained yet.
describe("CnnModel vs PyTorch parity", () => {
  const modelPath = join(ART, "cnn_model.json");
  const metaPath = join(ART, "cnn_meta.json");
  const checkPath = join(ART, "cnn_check_vectors.json");
  const ready = existsSync(modelPath) && existsSync(metaPath) && existsSync(checkPath);

  it.runIf(ready)("matches PyTorch probabilities on held-out vectors", async () => {
    const model = JSON.parse(readFileSync(modelPath, "utf8"));
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as CnnMetaJson;
    const checks: { url: string; x: number[]; p: number }[] = JSON.parse(readFileSync(checkPath, "utf8"));

    const cnn = CnnModel.fromArtifacts(model, meta);
    let maxDiff = 0;
    for (const { url, x, p } of checks) {
      const got = await cnn.predict(x, url);
      maxDiff = Math.max(maxDiff, Math.abs(got - p));
    }
    // float64 (JS) vs float32 (PyTorch) — a small tolerance, far tighter than
    // anything that would change a verdict.
    expect(maxDiff).toBeLessThan(1e-4);
  });

  it.runIf(ready)("returns a probability in [0,1]", async () => {
    const model = JSON.parse(readFileSync(modelPath, "utf8"));
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as CnnMetaJson;
    const cnn = CnnModel.fromArtifacts(model, meta);
    const p = await cnn.predict(new Array(meta.n_features).fill(0), "https://example.com");
    expect(p).toBeGreaterThanOrEqual(0);
    expect(p).toBeLessThanOrEqual(1);
  });

  // predictRaw is the same forward pass minus the final sigmoid (P4: the UI
  // ranks the logit against bench percentiles instead of showing saturated p).
  it.runIf(ready)("predictRaw is the pre-sigmoid logit of predict", async () => {
    const model = JSON.parse(readFileSync(modelPath, "utf8"));
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as CnnMetaJson;
    const checks: { url: string; x: number[] }[] = JSON.parse(readFileSync(checkPath, "utf8"));
    const cnn = CnnModel.fromArtifacts(model, meta);
    for (const { url, x } of checks) {
      const logit = await cnn.predictRaw(x, url);
      const p = await cnn.predict(x, url);
      expect(Math.abs(1 / (1 + Math.exp(-logit)) - p)).toBeLessThan(1e-12);
    }
  });
});
