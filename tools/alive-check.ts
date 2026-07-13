// Alive-check a blocklist feed via Cloudflare DoH (1.1.1.1) — privacy-preserving:
// only Cloudflare sees the queries, we NEVER contact the phishing sites, so the
// operator's IP never reaches the attacker. Part of the Phase 6 freshness pipeline.
//
// Reads one or more feeds, extracts unique HOSTS, resolves each (A/AAAA), and
// writes the feed LINES whose host is alive. Classification:
//   - ALIVE     : DoH Status 0 with an A/AAAA answer (resolves to an IP)
//   - DEAD      : NXDOMAIN (Status 3) — the common phishing death mode; dropped
//   - UNCERTAIN : NODATA / SERVFAIL / timeout after one retry — KEPT (conservative:
//                 never drop a possibly-live phishing domain to shrink the list)
//
// INCREMENTAL by default: verdicts persist in a cache (train/data/alive-cache.tsv)
// and only never-seen hosts are resolved — adding a list to train/data/feeds-extra/
// costs only its NEW hosts. FULL=1 re-resolves the whole union (on demand; it is
// also the only way a dead domain can come back). SEED_FROM= imports the OUT file
// of a previous full run into an empty cache (valid only if it was produced from
// the current feeds).
//
//   npm run kanon:alive                     # incrémental (cache)
//   FULL=1 npm run kanon:alive              # re-check complet, sur commande
//   FEEDS=a.txt,b.txt OUT=... CONCURRENCY=100 [LIMIT=] npx tsx tools/alive-check.ts

import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, isAbsolute } from "node:path";
import {
  parseAliveCache,
  serializeAliveCache,
  hostsToCheck,
  seedAliveCache,
  type AliveCache,
  type AliveVerdict,
} from "./alive-cache.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXTRA_DIR = join("train", "data", "feeds-extra");

/** Canonical union + every .txt list dropped in train/data/feeds-extra/. */
function defaultFeeds(): string[] {
  const feeds = ["train/data/phishing.txt"];
  const dir = join(ROOT, EXTRA_DIR);
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).sort()) if (f.endsWith(".txt")) feeds.push(join(EXTRA_DIR, f));
  }
  return feeds;
}

const FEEDS = process.env.FEEDS ? process.env.FEEDS.split(",") : defaultFeeds();
const OUT = process.env.OUT ?? "train/data/blocklist-feed.alive.txt";
const CACHE = process.env.CACHE ?? "train/data/alive-cache.tsv";
const FULL = process.env.FULL === "1";
const SEED_FROM = process.env.SEED_FROM;
const CONCURRENCY = process.env.CONCURRENCY ? parseInt(process.env.CONCURRENCY, 10) : 100;
const LIMIT = process.env.LIMIT ? parseInt(process.env.LIMIT, 10) : Infinity;
const TIMEOUT_MS = process.env.TIMEOUT_MS ? parseInt(process.env.TIMEOUT_MS, 10) : 5000;
const PROGRESS = process.env.PROGRESS ?? join(ROOT, "dist", "alive-progress.json");

function abs(p: string): string { return isAbsolute(p) ? p : join(ROOT, p); }

function readFeed(p: string): string[] {
  if (!existsSync(abs(p))) return [];
  return readFileSync(abs(p), "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
}

/** Host (DNS name) of a bare-host or full-URL feed entry. */
function hostOf(entry: string): string | null {
  let s = entry;
  if (!/^[a-z]+:\/\//i.test(s)) s = "http://" + s;
  try { return new URL(s).hostname.toLowerCase().replace(/\.$/, ""); } catch { return null; }
}

async function resolveOnce(host: string, type: "A" | "AAAA"): Promise<{ status: number; hasIp: boolean } | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { Status?: number; Answer?: { type: number }[] };
    const wanted = type === "A" ? 1 : 28;
    const hasIp = Array.isArray(j.Answer) && j.Answer.some((a) => a.type === wanted);
    return { status: j.Status ?? -1, hasIp };
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function classify(host: string): Promise<AliveVerdict> {
  // A record first; a positive answer is enough. One retry on transient failure.
  for (let attempt = 0; attempt < 2; attempt++) {
    const a = await resolveOnce(host, "A");
    if (a) {
      if (a.hasIp) return "alive";
      if (a.status === 3) {
        // NXDOMAIN for A — confirm the name really doesn't exist (some hosts are AAAA-only).
        const aaaa = await resolveOnce(host, "AAAA");
        if (aaaa?.hasIp) return "alive";
        if (aaaa && aaaa.status === 3) return "dead";
        return "uncertain";
      }
      return "uncertain"; // Status 0 NODATA / SERVFAIL(2) etc.
    }
  }
  return "uncertain"; // network/timeout after retry
}

async function main() {
  const t0 = Date.now();
  // Union of feed lines, keyed by host so we resolve each host ONCE but can keep
  // every original line that shares an alive host.
  const linesByHost = new Map<string, string[]>();
  let totalLines = 0;
  for (const f of FEEDS) {
    for (const line of readFeed(f)) {
      const h = hostOf(line);
      if (!h) continue;
      totalLines++;
      (linesByHost.get(h) ?? linesByHost.set(h, []).get(h)!).push(line);
    }
  }

  const cache: AliveCache = existsSync(abs(CACHE)) ? parseAliveCache(readFileSync(abs(CACHE), "utf8")) : new Map();

  if (SEED_FROM) {
    const seedHosts = new Set<string>();
    for (const line of readFeed(SEED_FROM)) {
      const h = hostOf(line);
      if (h) seedHosts.add(h);
    }
    const { seededAlive, seededDead } = seedAliveCache(linesByHost.keys(), seedHosts, cache);
    process.stderr.write(`  seed ${SEED_FROM} : ${seededAlive} alive + ${seededDead} dead importés (les entrées existantes priment)\n`);
  }

  let hosts = hostsToCheck(linesByHost.keys(), cache, FULL);
  if (hosts.length > LIMIT) hosts = hosts.slice(0, LIMIT);
  process.stderr.write(`  feeds: ${FEEDS.join(", ")}\n`);
  process.stderr.write(`  ${totalLines} lignes -> ${linesByHost.size} hôtes uniques ; cache ${CACHE} : ${cache.size} verdicts\n`);
  process.stderr.write(`  à résoudre : ${hosts.length}${FULL ? " (FULL=1, re-check complet)" : " (nouveaux seulement)"}` + (LIMIT !== Infinity ? ` (limité à ${hosts.length})` : "") + `\n`);
  process.stderr.write(`  concurrence ${CONCURRENCY}, timeout ${TIMEOUT_MS}ms\n\n`);

  const counts = { alive: 0, dead: 0, uncertain: 0 };
  const checkedNow = new Set<string>();
  let done = 0;
  let idx = 0;

  async function worker() {
    while (idx < hosts.length) {
      const host = hosts[idx++]!;
      const v = await classify(host);
      counts[v]++;
      checkedNow.add(host);
      cache.set(host, { verdict: v, checkedAt: Math.floor(Date.now() / 1000) });
      if (++done % 2000 === 0) {
        const rate = done / ((Date.now() - t0) / 1000);
        const eta = (hosts.length - done) / rate;
        process.stderr.write(`  ${done}/${hosts.length}  ${rate.toFixed(0)}/s  ETA ${(eta/60).toFixed(1)}min  [alive ${counts.alive} dead ${counts.dead} unc ${counts.uncertain}]\r`);
        try { writeFileSync(PROGRESS, JSON.stringify({ done, total: hosts.length, counts, rate })); } catch { /* ignore */ }
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  process.stderr.write("\n");

  writeFileSync(abs(CACHE), serializeAliveCache(cache));

  // Emit every feed line whose host survived (alive or uncertain), whether the
  // verdict comes from this run or from the cache. A host without verdict
  // (LIMIT truncation) is dropped from OUT but not cached — next run retries it.
  const kept: string[] = [];
  let fromCache = 0;
  let unknown = 0;
  for (const [host, lines] of linesByHost) {
    const e = cache.get(host);
    if (!e) { unknown++; continue; }
    if (e.verdict !== "dead") kept.push(...lines);
    if (!checkedNow.has(host)) fromCache++;
  }
  writeFileSync(abs(OUT), kept.join("\n") + (kept.length ? "\n" : ""));

  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  console.log(`\n  terminé en ${secs}s`);
  console.log(`  résolus ce run : alive ${counts.alive}  dead ${counts.dead}  uncertain ${counts.uncertain}  (+ ${fromCache} verdicts relus du cache${unknown ? `, ${unknown} hôtes sans verdict ignorés` : ""})`);
  console.log(`  cache -> ${CACHE} (${cache.size} hôtes)`);
  console.log(`  -> ${kept.length} lignes de feed conservées dans ${OUT}`);
}

main();
