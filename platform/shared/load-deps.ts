import type { EngineDeps } from "../../core/engines/index.js";
import { FeatureExtractor, type FeatureAssets } from "../../core/lookalike/features.js";
import { CnnModel, type CnnWeightsJson, type CnnMetaJson } from "../../core/ml/cnn-model.js";
import { binaryKanonDeps } from "../../core/kanon/artifacts.js";

// Turns the data artifacts shipped inside the extension (dist/<browser>/data/,
// assembled by tools/build-ext.ts) into the `EngineDeps` that `buildEngines`
// expects. Mirrors the production choices of eval/load-model.ts and
// tools/warning-preview.ts: CNN backend (pure-TS CnnModel — no onnxruntime, see
// platform/README.md), k-anonymity blocklist over the compact binary artifact
// kanon.bin (LOCAL exact confirmation: zero FP, zero network — searched in
// place, no JSON blowup), popular domains pre-filtered at build time.
//
// Like core/kanon/artifacts.ts, LOADING stays the caller's job: the background
// entries pass fetch(runtime.getURL(path)) wrappers, tests pass node:fs reads.
// This keeps the file browser-agnostic and unit-testable.
//
// STRICT on purpose: a missing/corrupt artifact throws (naming the file) rather
// than silently running with fewer engines — a build problem must be loud. The
// background entries are the fail-OPEN layer: if init fails, navigation is
// never blocked (see platform/*/background.ts).

export type FetchJson = (path: string) => Promise<unknown>;
/** Same contract for the binary artifacts (kanon.bin). */
export type FetchBytes = (path: string) => Promise<Uint8Array>;

/** Extension-root-relative paths of the artifacts tools/build-ext.ts ships. */
export const DATA_PATHS = {
  featureAssets: "data/feature-assets.json",
  cnnModel: "data/cnn_model.json",
  cnnMeta: "data/cnn_meta.json",
  /** CNN URL (tâche 8) : seconde famille d'artefacts, moteur corroboratif. */
  cnnUrlModel: "data/cnn_url_model.json",
  cnnUrlMeta: "data/cnn_url_meta.json",
  kanonBin: "data/kanon/kanon.bin",
  popularDomains: "data/popular-domains.json",
} as const;

async function fetchOrThrow<T>(fetchJson: FetchJson, path: string): Promise<T> {
  try {
    return (await fetchJson(path)) as T;
  } catch (err) {
    throw new Error(`[load-deps] artefact illisible: ${path} — rebuild via \`npm run build:ext\` (${err})`);
  }
}

async function fetchBytesOrThrow(fetchBytes: FetchBytes, path: string): Promise<Uint8Array> {
  try {
    return await fetchBytes(path);
  } catch (err) {
    throw new Error(`[load-deps] artefact illisible: ${path} — rebuild via \`npm run build:ext\` (${err})`);
  }
}

/** ML threshold: single source of truth is cnn_meta.json (recomputed by every
 *  retraining — never hardcode it). Same fallback as eval/load-model.ts. */
export async function loadEngineDeps(fetchJson: FetchJson, fetchBytes: FetchBytes): Promise<EngineDeps> {
  const [assets, weights, meta, urlWeights, urlMeta, kanonBin, popular] = await Promise.all([
    fetchOrThrow<FeatureAssets>(fetchJson, DATA_PATHS.featureAssets),
    fetchOrThrow<CnnWeightsJson>(fetchJson, DATA_PATHS.cnnModel),
    fetchOrThrow<CnnMetaJson>(fetchJson, DATA_PATHS.cnnMeta),
    fetchOrThrow<CnnWeightsJson>(fetchJson, DATA_PATHS.cnnUrlModel),
    fetchOrThrow<CnnMetaJson>(fetchJson, DATA_PATHS.cnnUrlMeta),
    fetchBytesOrThrow(fetchBytes, DATA_PATHS.kanonBin),
    fetchOrThrow<string[]>(fetchJson, DATA_PATHS.popularDomains),
  ]);

  // Un seul extracteur : les DEUX CNN consomment les mêmes 19 features (assets
  // bigrammes partagés) ; chaque famille garde SA méta (seuil, stats, L).
  const extractor = new FeatureExtractor(assets);
  return {
    ml: {
      extractor,
      classifier: CnnModel.fromArtifacts(weights, meta),
      threshold: meta.threshold ?? 0.5,
      logitPercentiles: meta.logit_percentiles,
      thresholds: meta.thresholds,
    },
    mlUrl: {
      extractor,
      classifier: CnnModel.fromArtifacts(urlWeights, urlMeta),
      threshold: urlMeta.threshold ?? 0.5,
      logitPercentiles: urlMeta.logit_percentiles,
      thresholds: urlMeta.thresholds,
    },
    kanon: binaryKanonDeps(kanonBin),
    popularDomains: new Set(popular),
  };
}
