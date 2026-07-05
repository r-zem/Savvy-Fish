// Builds the k-anonymity databases from the same feeds as the Bloom builder.
// Produces TWO artifacts with different destinations in production:
//   dist/kanon/prefixes.json   -> SHIPPED TO THE CLIENT (just hash prefixes)
//   dist/kanon/buckets.json     -> STAYS ON THE BACKEND (prefix -> full hashes)
//
//   FEED_FILE=train/data/phishing.train.txt PREFIX_BYTES=4 npx tsx tools/build-kanon.ts

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, isAbsolute } from "node:path";
import { insertKeys } from "../core/canonicalize.js";
import { sha256hex, prefixOf } from "../core/kanon/hash.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PREFIX_BYTES = process.env.PREFIX_BYTES ? parseInt(process.env.PREFIX_BYTES, 10) : 4;
const SOURCES = process.env.FEED_FILE
  ? [process.env.FEED_FILE]
  : ["feeds/openphish-sample.txt", "feeds/domains-sample.txt"];

function readFeed(p: string): string[] {
  const path = isAbsolute(p) ? p : join(ROOT, p);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

async function main() {
  const keys = new Set<string>();
  for (const src of SOURCES) for (const entry of readFeed(src)) for (const k of insertKeys(entry)) keys.add(k);

  const buckets: Record<string, string[]> = {};
  const prefixes = new Set<string>();
  let n = 0;
  for (const key of keys) {
    const full = await sha256hex(key);
    const prefix = prefixOf(full, PREFIX_BYTES);
    prefixes.add(prefix);
    (buckets[prefix] ??= []).push(full);
    if (++n % 50000 === 0) process.stderr.write(`  ...hashed ${n}/${keys.size}\r`);
  }
  process.stderr.write("\r");

  const out = join(ROOT, "dist", "kanon");
  if (!existsSync(out)) mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "prefixes.json"), JSON.stringify({ prefixBytes: PREFIX_BYTES, prefixes: [...prefixes].sort() }));
  writeFileSync(join(out, "buckets.json"), JSON.stringify({ prefixBytes: PREFIX_BYTES, buckets }));

  // Pas de Math.max(...spread) : à l'échelle d'un feed réel (centaines de
  // milliers de buckets) le spread dépasse la pile d'appels.
  let maxBucket = 0;
  for (const b of Object.values(buckets)) if (b.length > maxBucket) maxBucket = b.length;
  console.log(`  ${keys.size} keys -> ${prefixes.size} prefixes (${PREFIX_BYTES}-byte), largest bucket ${maxBucket}`);
  console.log(`  client DB -> dist/kanon/prefixes.json   backend DB -> dist/kanon/buckets.json`);
}

main();
