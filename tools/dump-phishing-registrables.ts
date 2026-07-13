// Dump the set of REGISTRABLE domains (eTLD+1) seen anywhere on the phishing
// side of the corpus. Consumed by train/ingest_cc_urls.py: when building the
// legit URL corpus from Common Crawl, any registrable that ever appears in a
// phishing feed is excluded from the legit side entirely — a domain with
// phishing history (dedicated OR compromised-legit) must not contribute
// "legitimate" URLs, in either label direction (label noise both ways).
//
// Sources (all under train/data/):
//   phishing.txt            hostnames (full feed)
//   feeds-extra/*.txt       manual additions (full URLs or hostnames)
//   url/phishing_url.txt    URL-level phishing feed (full URLs)
//
// Output: one registrable per line, sorted — train/data/url/phishing-registrables.txt
//
//   npx tsx tools/dump-phishing-registrables.ts
//   OUT_FILE=... npx tsx tools/dump-phishing-registrables.ts

import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parse } from "tldts";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "train", "data");
const OUT_FILE = process.env.OUT_FILE ?? join(DATA, "url", "phishing-registrables.txt");

function readLines(path: string): string[] {
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

/** Exact hostname of a phishing entry (bare host or full URL) — same contract
 *  as ingest-umbrella.ts. */
function phishingHost(line: string): string {
  let s = line.toLowerCase();
  if (/^[a-z]+:\/\//.test(s)) {
    try {
      return new URL(s).hostname.replace(/\.$/, "");
    } catch {
      s = s.replace(/^[a-z]+:\/\//, "");
    }
  }
  return s.split("/")[0]!.split("?")[0]!.replace(/\.$/, "");
}

function main(): void {
  const sources: Array<[string, string]> = [
    ["phishing.txt", join(DATA, "phishing.txt")],
    ["url/phishing_url.txt", join(DATA, "url", "phishing_url.txt")],
  ];
  if (existsSync(join(DATA, "feeds-extra"))) {
    for (const f of readdirSync(join(DATA, "feeds-extra"))) {
      if (f.endsWith(".txt")) sources.push([`feeds-extra/${f}`, join(DATA, "feeds-extra", f)]);
    }
  }

  const registrables = new Set<string>();
  for (const [label, path] of sources) {
    if (!existsSync(path)) {
      console.error(`  ! source introuvable (ignorée) : ${label}`);
      continue;
    }
    let kept = 0, dropped = 0;
    for (const line of readLines(path)) {
      const host = phishingHost(line);
      const parsed = parse(host);
      if (!parsed.domain || parsed.isIp) { dropped++; continue; }
      registrables.add(parsed.domain);
      kept++;
    }
    console.log(`  ${label}: ${kept} entrées, ${dropped} sans registrable (IP/malformé)`);
  }

  const sorted = [...registrables].sort();
  writeFileSync(OUT_FILE, sorted.join("\n") + "\n");
  console.log(`  -> ${OUT_FILE} : ${sorted.length} registrables uniques`);
}

main();
