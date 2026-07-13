// Builds the k-anonymity databases from the same feeds as the Bloom builder.
// Produces THREE artifacts with different destinations in production:
//   dist/kanon/kanon.bin       -> SHIPPED TO THE CLIENT (sorted truncated hashes,
//                                 compact binary — the prod default, cf. binary.ts)
//   dist/kanon/prefixes.json   -> client DB of the HTTP wiring (HttpConfirmer,
//                                 future option if the feed outgrows local storage)
//   dist/kanon/buckets.json    -> STAYS ON THE BACKEND (prefix -> full hashes,
//                                 served by tools/kanon-server.ts)
//
//   FEED_FILE=train/data/phishing.train.txt PREFIX_BYTES=4 npx tsx tools/build-kanon.ts

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, isAbsolute } from "node:path";
import { sha256hex, prefixOf } from "../core/kanon/hash.js";
import { encodeKanonBinary, MIN_HASH_BYTES } from "../core/kanon/binary.js";
import { collectFeedKeys } from "./feed-vetting.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PREFIX_BYTES = process.env.PREFIX_BYTES ? parseInt(process.env.PREFIX_BYTES, 10) : 4;
const HASH_BYTES = process.env.HASH_BYTES ? parseInt(process.env.HASH_BYTES, 10) : MIN_HASH_BYTES;
const SOURCES = process.env.FEED_FILE
  ? [process.env.FEED_FILE]
  : ["feeds/openphish-sample.txt", "feeds/domains-sample.txt"];

function readFeed(p: string): string[] {
  const path = isAbsolute(p) ? p : join(ROOT, p);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

async function main() {
  // Pas de push(...spread) : à l'échelle d'un feed réel le spread déborde la pile.
  const entries: string[] = [];
  for (const src of SOURCES) for (const e of readFeed(src)) entries.push(e);
  // `isKnownLegitDomain` > blocklist (décision utilisateur 2026-07-05) : toute
  // entrée de feed dont le registrable ∈ brands.legit est REJETÉE (jamais
  // insérée) et loguée pour revue — vetting sur NOTRE liste curatée, jamais sur
  // Tranco (gamable, contient du phishing).
  const { keys, rejected } = collectFeedKeys(entries);
  if (rejected.length > 0) {
    process.stderr.write(`  ! ${rejected.length} entrée(s) rejetée(s) (registrable ∈ brands.legit) :\n`);
    for (const r of rejected) process.stderr.write(`      ${r.entry}  (${r.registrable})\n`);
  }

  const buckets: Record<string, string[]> = {};
  const prefixes = new Set<string>();
  const fulls: string[] = [];
  let n = 0;
  for (const key of keys) {
    const full = await sha256hex(key);
    const prefix = prefixOf(full, PREFIX_BYTES);
    prefixes.add(prefix);
    (buckets[prefix] ??= []).push(full);
    fulls.push(full);
    if (++n % 50000 === 0) process.stderr.write(`  ...hashed ${n}/${keys.size}\r`);
  }
  process.stderr.write("\r");

  const out = join(ROOT, "dist", "kanon");
  if (!existsSync(out)) mkdirSync(out, { recursive: true });
  const bin = encodeKanonBinary(fulls, PREFIX_BYTES, HASH_BYTES);
  writeFileSync(join(out, "kanon.bin"), bin);
  writeFileSync(join(out, "prefixes.json"), JSON.stringify({ prefixBytes: PREFIX_BYTES, prefixes: [...prefixes].sort() }));
  writeFileSync(join(out, "buckets.json"), JSON.stringify({ prefixBytes: PREFIX_BYTES, buckets }));

  // Pas de Math.max(...spread) : à l'échelle d'un feed réel (centaines de
  // milliers de buckets) le spread dépasse la pile d'appels.
  let maxBucket = 0;
  for (const b of Object.values(buckets)) if (b.length > maxBucket) maxBucket = b.length;
  console.log(`  ${keys.size} keys -> ${prefixes.size} prefixes (${PREFIX_BYTES}-byte), largest bucket ${maxBucket}`);
  console.log(`  client artifact -> dist/kanon/kanon.bin (${(bin.length / 1024).toFixed(0)} Ko, hashes ${HASH_BYTES} o)`);
  console.log(`  HTTP-wiring DB  -> dist/kanon/prefixes.json   backend DB -> dist/kanon/buckets.json`);
}

main();
