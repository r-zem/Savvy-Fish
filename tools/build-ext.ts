// tools/build-ext.ts — assemble a LOADABLE unpacked extension root under dist/<browser>/.
//
// Why this exists: in MV3 the manifest's directory IS the extension root, and `..`
// paths are forbidden. This script therefore assembles everything into one flat root:
//   manifest.json   platform/<browser>/manifest.json
//   background.js   platform/<browser>/background.ts bundled by esbuild (core/ + shared/)
//   ui/…            the shared dumb renderers (popup, warning, banner)
//   ui/assets/…     brand assets (icons + logo), copied verbatim from ui/assets/
//   data/…          the engine artifacts (model, kanon, popular domains) that
//                   platform/shared/load-deps.ts fetches at startup — the packaged
//                   paths come from its DATA_PATHS so build and load can't drift.
//
// Usage:  npm run build:ext            (both)   → dist/chrome, dist/firefox
//         npm run build:ext:chrome / :firefox
// Then load the folder as an unpacked / temporary extension (see platform/README.md).
//
// Bundling gotchas (documented in platform/README.md — keep in sync):
//   - core/orchestrate.ts reads process.env.PHISHGUARD_DEBUG → `define`d away
//     (no `process` in a service worker).
//   - core/kanon/hash.ts dynamically imports node:crypto as a Node-only fallback;
//     browsers always take the globalThis.crypto path → marked external.
import { rmSync, mkdirSync, copyFileSync, cpSync, existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";
import { loadPopularDomains } from "../eval/load-legit.js";
import { DATA_PATHS } from "../platform/shared/load-deps.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Runtime UI files only — README / demo host page stay out of the shipped root.
const UI_RUNTIME = ["popup.html", "popup.js", "warning.html", "warning.js", "banner.js", "i18n.js"];

const TRANCO = join(root, "train", "data", "tranco.txt");
// Feed complet courant (pas le split train) : la prod purge avec tout ce qu'elle a.
const PHISH_FEED = join(root, "train", "data", "phishing.txt");

// Where each packaged data file comes from (packaged path -> repo source).
// popular-domains.json is GENERATED below, not copied.
const DATA_SOURCES: Record<string, { src: string; hint: string }> = {
  [DATA_PATHS.featureAssets]: {
    src: join(root, "train", "artifacts", "feature-assets.json"),
    hint: "entraîner le modèle (voir train/README.md)",
  },
  [DATA_PATHS.cnnModel]: {
    src: join(root, "train", "artifacts", "cnn_model.json"),
    hint: "entraîner le CNN : python3 train/train_cnn.py (voir train/README.md)",
  },
  [DATA_PATHS.cnnMeta]: {
    src: join(root, "train", "artifacts", "cnn_meta.json"),
    hint: "entraîner le CNN : python3 train/train_cnn.py (voir train/README.md)",
  },
  [DATA_PATHS.cnnUrlModel]: {
    src: join(root, "train", "artifacts", "cnn_url_model.json"),
    hint: "entraîner le CNN URL : bash train/run-url-train.sh (voir train/README.md)",
  },
  [DATA_PATHS.cnnUrlMeta]: {
    src: join(root, "train", "artifacts", "cnn_url_meta.json"),
    hint: "entraîner le CNN URL : bash train/run-url-train.sh (voir train/README.md)",
  },
  [DATA_PATHS.kanonBin]: {
    src: join(root, "dist", "kanon", "kanon.bin"),
    hint: "npm run build:kanon",
  },
};

function die(msg: string): never {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

// Fail fast, before touching dist/: every artifact must exist.
for (const [packaged, { src, hint }] of Object.entries(DATA_SOURCES)) {
  if (!existsSync(src)) die(`artefact manquant pour ${packaged} : ${src}\n  → ${hint}`);
}
if (!existsSync(TRANCO)) die(`liste Tranco manquante : ${TRANCO} (requise pour popular-domains)`);
if (!existsSync(PHISH_FEED)) die(`feed phishing manquant : ${PHISH_FEED} (requis pour purger les hébergeurs abusés de popular-domains)`);

// Popular registrables: SAME filter as the eval (loadPopularDomains: Tranco
// top-100k minus PSL-private wildcard hosts minus abused hosters) — an
// invariant, so the bench numbers reflect what actually ships. Prod difference:
// the abuse purge uses the FULL current feed (the eval sticks to the train
// feed, blocklist discipline — see load-legit.ts). Computed once, shared.
console.log("… popular-domains (Tranco top-100k, filtres PSL privé + hébergeurs abusés — quelques secondes)");
const popularJson = JSON.stringify([...loadPopularDomains(TRANCO, PHISH_FEED)!]);

function build(browser: "chrome" | "firefox"): void {
  const out = join(root, "dist", browser);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(join(out, "ui"), { recursive: true });

  copyFileSync(join(root, "platform", browser, "manifest.json"), join(out, "manifest.json"));
  for (const f of UI_RUNTIME) copyFileSync(join(root, "ui", f), join(out, "ui", f));
  cpSync(join(root, "ui", "assets"), join(out, "ui", "assets"), { recursive: true });

  for (const [packaged, { src }] of Object.entries(DATA_SOURCES)) {
    const dest = join(out, packaged);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
  }
  writeFileSync(join(out, DATA_PATHS.popularDomains), popularJson);

  buildSync({
    entryPoints: [join(root, "platform", browser, "background.ts")],
    outfile: join(out, "background.js"),
    bundle: true,
    format: "iife", // Chrome SW and Firefox event page both load plain scripts
    platform: "browser",
    target: browser === "chrome" ? ["chrome110"] : ["firefox115"],
    define: { "process.env.PHISHGUARD_DEBUG": "undefined" },
    external: ["node:crypto"],
    sourcemap: false,
    minify: false, // lisible pour la revue AMO/Web Store
    logLevel: "warning",
  });

  console.log(`✓ ${browser} → dist/${browser} (charger ce dossier non empaqueté)`);
}

const target = process.argv[2];
if (target === "chrome" || target === "firefox") {
  build(target);
} else {
  build("chrome");
  build("firefox");
}
