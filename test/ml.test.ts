import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { FeatureExtractor, FEATURE_NAMES, type FeatureAssets } from "../core/lookalike/features.js";
import { TreeModel } from "../core/ml/tree-model.js";
import { MlLookalikeEngine } from "../core/engines/ml-lookalike.js";
import { normalize } from "../core/normalize.js";
import type { Classifier } from "../core/ml/tree-model.js";

const ART = join(dirname(fileURLToPath(import.meta.url)), "..", "train", "artifacts");
const tinyAssets: FeatureAssets = { bigrams: { pa: 5, ay: 3 }, bigramTotal: 8, vocabSize: 2 };

describe("FeatureExtractor", () => {
  const fx = new FeatureExtractor(tinyAssets);
  const idx = (name: string) => FEATURE_NAMES.indexOf(name as (typeof FEATURE_NAMES)[number]);

  it("produces one value per feature name", () => {
    expect(fx.extract(normalize("https://secure-paypal.com/"))).toHaveLength(FEATURE_NAMES.length);
  });
  it("detects affixes and brand proximity on a combosquat", () => {
    const f = fx.extract(normalize("https://secure-paypal.com/"));
    expect(f[idx("has_affix")]).toBe(1);
    expect(f[idx("num_hyphens")]).toBe(1);
    expect(f[idx("min_brand_distance")]).toBe(0); // contains exact "paypal" token
  });
  it("is deterministic", () => {
    const a = fx.extract(normalize("https://peypol.com/"));
    const b = fx.extract(normalize("https://peypol.com/"));
    expect(a).toEqual(b);
  });
});

// Cross-validates the pure-TS evaluator against the probabilities Python produced
// at training time. Skips gracefully if the model hasn't been trained.
describe("TreeModel vs Python parity", () => {
  const dumpPath = join(ART, "model_dump.json");
  const checkPath = join(ART, "check_vectors.json");
  const ready = existsSync(dumpPath) && existsSync(checkPath);

  it.runIf(ready)("matches LightGBM probabilities on held-out vectors", async () => {
    const model = TreeModel.fromDump(JSON.parse(readFileSync(dumpPath, "utf8")));
    const checks: { x: number[]; p: number }[] = JSON.parse(readFileSync(checkPath, "utf8"));
    for (const { x, p } of checks) {
      expect(Math.abs((await model.predict(x)) - p)).toBeLessThan(1e-6);
    }
  });
});

describe("MlLookalikeEngine", () => {
  const fx = new FeatureExtractor(tinyAssets);
  const fixed = (p: number): Classifier => ({ async predict() { return p; } });

  it("emits nothing below threshold", async () => {
    const e = new MlLookalikeEngine(fx, fixed(0.3), 0.5);
    expect(await e.analyze(normalize("https://weird-domain.xyz/"))).toHaveLength(0);
  });
  it("emits a scaled signal above threshold", async () => {
    const e = new MlLookalikeEngine(fx, fixed(0.99), 0.5);
    const sigs = await e.analyze(normalize("https://weird-domain.xyz/"));
    expect(sigs).toHaveLength(1);
    expect(sigs[0]!.severity).toBeGreaterThan(0.8);
  });
  it("never flags a known-legit brand domain, even if the model says so", async () => {
    const e = new MlLookalikeEngine(fx, fixed(0.99), 0.5);
    expect(await e.analyze(normalize("https://paypal.com/"))).toHaveLength(0);
  });
  it("does not leak", () => {
    expect(new MlLookalikeEngine(fx, fixed(0), 0.5).mayLeakData).toBe(false);
  });

  // Invariant anti-skew (remarques.md 2026-07-04) : le corpus d'entraînement est
  // du `https://<hostname>` nu, donc le classifieur doit recevoir EXACTEMENT
  // cette forme — jamais le chemin/query, hors-distribution pour le CNN.
  it("feeds the classifier the host-only training form, path/query ignored", async () => {
    const seen: string[] = [];
    const spy: Classifier = { async predict(_f, url) { seen.push(url ?? ""); return 0; } };
    const e = new MlLookalikeEngine(fx, spy, 0.5);
    await e.analyze(normalize("https://account.example.xyz/authorize?app=mail&state=abc"));
    await e.analyze(normalize("https://account.example.xyz"));
    expect(seen).toEqual(["https://account.example.xyz", "https://account.example.xyz"]);
  });
});
