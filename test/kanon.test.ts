import { describe, it, expect } from "vitest";
import { sha256hex, prefixOf } from "../core/kanon/hash.js";
import { KAnonymityBlocklist } from "../core/kanon/blocklist-kanon.js";
import { LocalConfirmer, type Confirmer } from "../core/kanon/confirmer.js";
import { insertKeys, lookupKeys } from "../core/canonicalize.js";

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
