import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { loadEngineDeps, DATA_PATHS, type FetchJson } from "../platform/shared/load-deps.js";
import { buildEngines, KAnonBlocklistEngine, BlocklistEngine } from "../core/engines/index.js";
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
  [DATA_PATHS.kanonPrefixes]: join(ROOT, "dist", "kanon", "prefixes.json"),
  [DATA_PATHS.kanonBuckets]: join(ROOT, "dist", "kanon", "buckets.json"),
};

const haveArtifacts = Object.values(SOURCE).every((p) => existsSync(p));

const fetchJson: FetchJson = async (path) => {
  if (path === DATA_PATHS.popularDomains) return ["google.com", "stackexchange.com"];
  const file = SOURCE[path];
  if (!file) throw new Error(`unexpected path: ${path}`);
  return JSON.parse(readFileSync(file, "utf8"));
};

describe.skipIf(!haveArtifacts)("loadEngineDeps (real artifacts)", () => {
  it("wires ml + kanon + popularDomains from the shipped artifacts", async () => {
    const deps = await loadEngineDeps(fetchJson);

    expect(deps.ml).toBeDefined();
    expect(deps.ml!.threshold).toBeGreaterThan(0.5); // recalibrated value, not the 0.5 fallback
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
    const deps = await loadEngineDeps(fetchJson);
    const engines = buildEngines("chrome", deps);
    // Both blocklist engines are named "blocklist" — distinguish by class.
    expect(engines.some((e) => e instanceof KAnonBlocklistEngine)).toBe(true);
    expect(engines.some((e) => e instanceof BlocklistEngine)).toBe(false);

    const verdict = await evaluateUrl("https://example.com/", engines);
    expect(verdict.level).toBe("ok");
    expect(verdict.leaked).toBe(false); // clean browsing never touches the network
  });

  it("throws a named error on a missing artifact", async () => {
    const broken: FetchJson = async (path) => {
      if (path === DATA_PATHS.cnnModel) throw new Error("404");
      return fetchJson(path);
    };
    await expect(loadEngineDeps(broken)).rejects.toThrow(/cnn_model\.json/);
  });
});
