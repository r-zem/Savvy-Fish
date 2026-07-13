import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadEngineDeps, DATA_PATHS, type FetchJson, type FetchBytes } from "../platform/shared/load-deps.js";
import { buildEngines, KAnonBlocklistEngine, BlocklistEngine, MlUrlLookalikeEngine } from "../core/engines/index.js";
import { evaluateUrl } from "../core/orchestrate.js";
import { normalize } from "../core/normalize.js";

// Integration check of the extension's dependency loading: the same artifacts
// tools/build-ext.ts ships (train/artifacts + dist/kanon) are read from disk
// through a fake fetchJson, and must yield fully-wired EngineDeps. Skipped when
// the artifacts have not been built/trained yet (same convention as the other
// artifact-dependent tests).

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Where each extension-relative data path actually lives in the repo. */
const SOURCE: Record<string, string> = {
  [DATA_PATHS.featureAssets]: join(ROOT, "train", "artifacts", "feature-assets.json"),
  [DATA_PATHS.cnnModel]: join(ROOT, "train", "artifacts", "cnn_model.json"),
  [DATA_PATHS.cnnMeta]: join(ROOT, "train", "artifacts", "cnn_meta.json"),
  [DATA_PATHS.cnnUrlModel]: join(ROOT, "train", "artifacts", "cnn_url_model.json"),
  [DATA_PATHS.cnnUrlMeta]: join(ROOT, "train", "artifacts", "cnn_url_meta.json"),
  [DATA_PATHS.kanonBin]: join(ROOT, "dist", "kanon", "kanon.bin"),
};

const haveArtifacts = Object.values(SOURCE).every((p) => existsSync(p));

const fetchJson: FetchJson = async (path) => {
  if (path === DATA_PATHS.popularDomains) return ["google.com", "stackexchange.com"];
  const file = SOURCE[path];
  if (!file) throw new Error(`unexpected path: ${path}`);
  return JSON.parse(readFileSync(file, "utf8"));
};

const fetchBytes: FetchBytes = async (path) => {
  const file = SOURCE[path];
  if (!file) throw new Error(`unexpected path: ${path}`);
  return new Uint8Array(readFileSync(file));
};

describe.skipIf(!haveArtifacts)("loadEngineDeps (real artifacts)", () => {
  it("wires ml + kanon + popularDomains from the shipped artifacts", async () => {
    const deps = await loadEngineDeps(fetchJson, fetchBytes);

    expect(deps.ml).toBeDefined();
    expect(deps.ml!.threshold).toBeGreaterThan(0.5); // recalibrated value, not the 0.5 fallback
    // Per-severity operating points (evaluate.py): high looser; low SHARES the
    // deploy threshold (cap-only mode, 2026-07-08 — the cap lives in the engine).
    expect(deps.ml!.thresholds).toBeDefined();
    expect(deps.ml!.thresholds!.medium).toBeCloseTo(deps.ml!.threshold, 10);
    expect(deps.ml!.thresholds!.low!).toBeCloseTo(deps.ml!.threshold, 10);
    expect(deps.ml!.thresholds!.high!).toBeLessThan(deps.ml!.threshold);
    // CNN URL (tâche 8) : seconde famille, SA méta (seuil/L propres), même extracteur.
    expect(deps.mlUrl).toBeDefined();
    expect(deps.mlUrl!.threshold).toBeGreaterThan(0.5);
    expect(deps.mlUrl!.thresholds!.high!).toBeLessThan(deps.mlUrl!.threshold);
    expect(deps.mlUrl!.extractor).toBe(deps.ml!.extractor); // assets partagés
    expect(deps.kanon).toBeDefined();
    expect(deps.kanon!.confirmer.mayLeakData).toBe(false); // local confirmer, zero network
    expect(deps.popularDomains).toEqual(new Set(["google.com", "stackexchange.com"]));

    // The classifier actually predicts (CNN backend reads the raw URL).
    const url = "https://paypa1-secure-login.top/verify";
    const p = await deps.ml!.classifier.predict(
      deps.ml!.extractor.extract(normalize(url)),
      url,
    );
    expect(p).toBeGreaterThanOrEqual(0);
    expect(p).toBeLessThanOrEqual(1);
  });

  it("feeds buildEngines: kanon engine (not bloom) + full evaluateUrl round-trip", async () => {
    const deps = await loadEngineDeps(fetchJson, fetchBytes);
    const engines = buildEngines("chrome", deps);
    // Both blocklist engines are named "blocklist" — distinguish by class.
    expect(engines.some((e) => e instanceof KAnonBlocklistEngine)).toBe(true);
    expect(engines.some((e) => e instanceof BlocklistEngine)).toBe(false);
    expect(engines.some((e) => e instanceof MlUrlLookalikeEngine)).toBe(true);

    const verdict = await evaluateUrl("https://example.com/", engines);
    expect(verdict.level).toBe("ok");
    expect(verdict.leaked).toBe(false); // clean browsing never touches the network
  });

  it("throws a named error on a missing artifact", async () => {
    const broken: FetchJson = async (path) => {
      if (path === DATA_PATHS.cnnModel) throw new Error("404");
      return fetchJson(path);
    };
    await expect(loadEngineDeps(broken, fetchBytes)).rejects.toThrow(/cnn_model\.json/);
  });
});
