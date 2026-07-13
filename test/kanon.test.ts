import { describe, it, expect } from "vitest";
import { sha256hex, prefixOf } from "../core/kanon/hash.js";
import { KAnonymityBlocklist } from "../core/kanon/blocklist-kanon.js";
import { LocalConfirmer, type Confirmer } from "../core/kanon/confirmer.js";
import { localKanonDeps } from "../core/kanon/artifacts.js";
import { insertKeys, lookupKeys } from "../core/canonicalize.js";
import { buildEngines, BlocklistEngine, KAnonBlocklistEngine } from "../core/engines/index.js";
import { BloomFilter } from "../core/bloom.js";
import { evaluateUrl } from "../core/orchestrate.js";

const PB = 4;

async function buildBuckets(feed: string[]): Promise<Record<string, string[]>> {
  const buckets: Record<string, string[]> = {};
  for (const entry of feed) {
    for (const key of insertKeys(entry)) {
      const full = await sha256hex(key);
      (buckets[prefixOf(full, PB)] ??= []).push(full);
    }
  }
  return buckets;
}
function prefixSet(buckets: Record<string, string[]>): Set<string> {
  return new Set(Object.keys(buckets));
}

describe("k-anonymity blocklist", () => {
  it("confirms a known-bad host", async () => {
    const buckets = await buildBuckets(["bad-host.info"]);
    const kb = new KAnonymityBlocklist(prefixSet(buckets), new LocalConfirmer(buckets), PB);
    const r = await kb.test("https://bad-host.info/anything");
    expect(r.bad).toBe(true);
    expect(r.queried).toBe(true);
  });

  it("does not query at all for a clean URL with no prefix match", async () => {
    const buckets = await buildBuckets(["bad-host.info"]);
    const kb = new KAnonymityBlocklist(prefixSet(buckets), new LocalConfirmer(buckets), PB);
    const r = await kb.test("https://github.com/");
    expect(r.bad).toBe(false);
    expect(r.queried).toBe(false);
  });

  it("rejects a prefix collision (no false positive)", async () => {
    // Build buckets for a real bad host, then ALSO add the prefix of a clean URL
    // to the local prefix set — but NOT its full hash to the bucket. The exact
    // confirm must still return clean.
    const buckets = await buildBuckets(["bad-host.info"]);
    const cleanFull = await sha256hex(lookupKeys("https://totally-clean.example/")[0]!);
    const cleanPrefix = prefixOf(cleanFull, PB);
    const prefixes = prefixSet(buckets);
    prefixes.add(cleanPrefix); // simulate a collision in the local prefix DB
    const kb = new KAnonymityBlocklist(prefixes, new LocalConfirmer(buckets), PB);
    const r = await kb.test("https://totally-clean.example/");
    expect(r.queried).toBe(true); // it did query (prefix matched)
    expect(r.bad).toBe(false); // but exact confirmation rejected it -> no FP
  });

  it("tracks the leak only when a query happens", async () => {
    const leaky: Confirmer = { mayLeakData: true, async confirm() { return []; } };
    expect(leaky.mayLeakData).toBe(true);
    const buckets = await buildBuckets(["bad-host.info"]);
    const kb = new KAnonymityBlocklist(prefixSet(buckets), leaky, PB);
    expect((await kb.test("https://github.com/")).queried).toBe(false); // no leak
    expect((await kb.test("https://bad-host.info/")).queried).toBe(true); // would leak a prefix
  });
});

// Tâche 6 : en prod le blocklist est k-anonymity par défaut — quand ses données
// sont fournies, la factory doit le préférer au Bloom (dont les ~0,2 % de FP
// sont in-silençables : l'allowlist n'exempte jamais le blocklist).
describe("buildEngines — k-anonymity blocklist is the production default", () => {
  async function kanonOf(feed: string[]) {
    const buckets = await buildBuckets(feed);
    return localKanonDeps(
      { prefixBytes: PB, prefixes: [...prefixSet(buckets)] },
      { buckets },
    );
  }

  it("prefers k-anonymity over Bloom when both are provided", async () => {
    const engines = buildEngines("chrome", {
      kanon: await kanonOf(["bad-host.info"]),
      blocklist: new BloomFilter(64, 1),
    });
    const blocklists = engines.filter((e) => e.name === "blocklist");
    expect(blocklists).toHaveLength(1);
    expect(blocklists[0]).toBeInstanceOf(KAnonBlocklistEngine);
    expect(blocklists[0]!.mayLeakData).toBe(false); // LocalConfirmer: fully offline
  });

  it("falls back to Bloom without kanon deps", () => {
    const engines = buildEngines("chrome", { blocklist: new BloomFilter(64, 1) });
    expect(engines.find((e) => e.name === "blocklist")).toBeInstanceOf(BlocklistEngine);
  });

  it("still blocks a confirmed feed entry end-to-end", async () => {
    const engines = buildEngines("chrome", { kanon: await kanonOf(["bad-host.info"]) });
    const verdict = await evaluateUrl("https://bad-host.info/login", engines);
    expect(verdict.level).toBe("block");
    expect(verdict.signals.some((s) => s.kind === "blocklist.feed_match")).toBe(true);
    expect(verdict.leaked).toBe(false); // local confirmation leaks nothing
  });

  // isKnownLegitDomain > blocklist, NON NÉGOCIABLE (décision utilisateur
  // 2026-07-05): the runtime guard neutralises a poisoned artifact even when the
  // feed literally contains a curated brand domain (www.google.com host-nu key).
  it("never blocks a known-legit brand domain, even if the feed poisons it", async () => {
    const engines = buildEngines("chrome", { kanon: await kanonOf(["www.google.com"]) });
    const verdict = await evaluateUrl("https://www.google.com/intl/en/chrome/", engines);
    expect(verdict.level).toBe("ok");
    expect(verdict.signals.some((s) => s.kind === "blocklist.feed_match")).toBe(false);
  });
});
