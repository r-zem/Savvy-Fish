// The "cron" builder. In production this runs server-side on a schedule,
// fetches the live feeds, and publishes the Bloom filter artifact that clients
// download. Here it reads local SAMPLE feeds so the build is offline and
// deterministic. Pass `--remote` to fetch the real feeds instead (requires
// network egress to the feed hosts).
//
//   npx tsx tools/build-blocklist.ts            # from local samples
//   npx tsx tools/build-blocklist.ts --remote   # from live feeds

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, isAbsolute } from "node:path";
import { BloomFilter } from "../core/bloom.js";
import { collectFeedKeys, type RejectedEntry } from "./feed-vetting.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

interface Source {
  name: string;
  /** Live feed URL used with --remote. */
  remoteUrl: string;
  /** Local sample used by default. */
  sample: string;
}

const SOURCES: Source[] = process.env.FEED_FILE
  ? [{ name: "custom", remoteUrl: "", sample: process.env.FEED_FILE }]
  : [
      { name: "openphish", remoteUrl: "https://openphish.com/feed.txt", sample: "feeds/openphish-sample.txt" },
      { name: "urlhaus", remoteUrl: "https://urlhaus.abuse.ch/downloads/text/", sample: "feeds/domains-sample.txt" },
    ];

const FP_RATE = 0.001;

async function loadSource(src: Source, remote: boolean): Promise<string> {
  if (remote) {
    const res = await fetch(src.remoteUrl);
    if (!res.ok) throw new Error(`${src.name}: HTTP ${res.status}`);
    return res.text();
  }
  return readFileSync(isAbsolute(src.sample) ? src.sample : join(ROOT, src.sample), "utf8");
}

function parseFeed(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
}

async function main() {
  const remote = process.argv.includes("--remote");

  // Collect distinct keys first so we can size the filter correctly. Known-legit
  // brand domains are vetted out at the source (isKnownLegitDomain > blocklist,
  // NON NÉGOCIABLE — cf. feed-vetting.ts).
  const keys = new Set<string>();
  const perSource: Record<string, number> = {};
  const rejected: RejectedEntry[] = [];
  for (const src of SOURCES) {
    let entries: string[] = [];
    try {
      entries = parseFeed(await loadSource(src, remote));
    } catch (err) {
      console.warn(`  ! ${src.name} failed (${(err as Error).message}); skipping`);
    }
    const before = keys.size;
    const res = collectFeedKeys(entries);
    for (const key of res.keys) keys.add(key);
    rejected.push(...res.rejected);
    perSource[src.name] = entries.length;
    const note = res.rejected.length ? ` (${res.rejected.length} rejetée(s) : known-legit)` : "";
    console.log(`  ${src.name}: ${entries.length} entries -> ${keys.size - before} new keys${note}`);
  }
  if (rejected.length > 0) {
    console.warn(`  ! ${rejected.length} entrée(s) rejetée(s) (registrable ∈ brands.legit) :`);
    for (const r of rejected) console.warn(`      ${r.entry}  (${r.registrable})`);
  }

  const filter = BloomFilter.optimal(keys.size, FP_RATE);
  for (const key of keys) filter.add(key);

  const artifact = {
    version: 1,
    builtAt: new Date().toISOString(),
    source: remote ? "remote" : "samples",
    feeds: perSource,
    items: keys.size,
    fpRate: FP_RATE,
    filter: filter.serialize(),
  };

  const outDir = join(ROOT, "dist");
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "blocklist.bloom.json");
  writeFileSync(outPath, JSON.stringify(artifact));

  const bytes = Math.ceil(filter.m / 8);
  console.log(
    `\n  built ${keys.size} keys -> ${filter.m} bits (${(bytes / 1024).toFixed(1)} KB), k=${filter.k}, p=${FP_RATE}`,
  );
  console.log(`  wrote ${outPath}`);
}

main();
