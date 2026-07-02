// Manual-validation helper for the Phase 5 UI surfaces. Runs a URL through the
// REAL engine stack (same buildEngines + evaluateUrl as the eval) and prints the
// verdict, the toolbar badge, and file:// URLs to eyeball each surface with the
// verdict encoded exactly as the background would (platform/shared/{warning,surface}.ts):
//   - popup        (always)
//   - banner-demo  (on `caution`)
//   - interstitial (on `block`)
//
//   npx tsx tools/warning-preview.ts                         # a real feeds/ block
//   npx tsx tools/warning-preview.ts <url>
//   npx tsx tools/warning-preview.ts <url> --allowlisted     # the "approved yet blocked" variant
//
// --allowlisted (or ALLOWLISTED=1) injects an allowlist containing the domain: the
// suspicion engines are bypassed but the blocklist still fires, so
// verdict.userAllowlisted === true and the block page shows the blunter "you
// approved this, but it's now flagged" message.

import { evaluateUrl } from "../core/orchestrate.js";
import { buildEngines } from "../core/engines/index.js";
import { normalize } from "../core/normalize.js";
import { loadBlocklistFromFile } from "../eval/load-blocklist.js";
import { buildWarningUrl } from "../platform/shared/warning.js";
import { badgeForVerdict, surfaceQuery } from "../platform/shared/surface.js";
import type { Allowlist } from "../core/types.js";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ARTIFACT = join(ROOT, "dist", "blocklist.bloom.json");
const uiPage = (name: string) => pathToFileURL(join(ROOT, "ui", name)).href;

async function main() {
  const args = process.argv.slice(2);
  // Accept the flag OR an env var: `--allowlisted` can be swallowed by npm if it
  // lands before the `--` separator; `ALLOWLISTED=1` always reaches the process.
  const allowlisted = args.includes("--allowlisted") || process.env.ALLOWLISTED === "1";
  const url = args.find((a) => !a.startsWith("--")) ?? "https://account-security-check.info/verify";

  if (!existsSync(ARTIFACT)) {
    console.error("! blocklist artifact missing — run `npm run build:blocklist` first");
    process.exit(1);
  }

  const engines = buildEngines("chrome", { blocklist: loadBlocklistFromFile(ARTIFACT) });
  const domain = normalize(url).registrableDomain;
  const allowlist: Allowlist | undefined = allowlisted ? { has: (d) => d === domain } : undefined;

  const verdict = await evaluateUrl(url, engines, undefined, allowlist);

  const badge = badgeForVerdict(verdict.level);
  console.log(`\nURL       : ${url}`);
  console.log(`mode      : ${allowlisted ? "ALLOWLISTED (domaine approuvé injecté)" : "normal"}`);
  console.log(`verdict   : ${verdict.level}  (score ${verdict.score.toFixed(2)})`);
  console.log(`userAllowlisted : ${verdict.userAllowlisted === true}`);
  console.log(`signals   : ${verdict.signals.map((s) => s.kind).join(", ") || "(none)"}`);
  console.log(`badge     : "${badge.text}" ${badge.color}  — ${badge.title}`);

  const q = surfaceQuery(verdict, allowlisted);
  console.log("\nOpen these in a browser to preview the Phase 5 surfaces:\n");
  console.log(`  popup : ${uiPage("popup.html")}?${q}`);
  if (verdict.level === "caution") {
    console.log(`  banner: ${uiPage("banner-demo.html")}?${q}`);
  }
  if (verdict.level === "block") {
    console.log(`  interstitial: ${buildWarningUrl(uiPage("warning.html"), verdict)}`);
  }
  console.log("");
}

main();
