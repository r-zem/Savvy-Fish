import { describe, it, expect } from "vitest";
import { BloomFilter } from "../core/bloom.js";
import { BlocklistEngine } from "../core/engines/blocklist.js";
import { insertKeys } from "../core/canonicalize.js";
import { normalize } from "../core/normalize.js";
import type { Signal } from "../core/types.js";

function buildFilter(feed: string[]): BloomFilter {
  const f = BloomFilter.optimal(100, 0.001);
  for (const entry of feed) for (const k of insertKeys(entry)) f.add(k);
  return f;
}

async function run(engine: BlocklistEngine, url: string): Promise<Signal[]> {
  return engine.analyze(normalize(url));
}

describe("BlocklistEngine", () => {
  it("blocks any page on a host-level feed entry", async () => {
    const e = new BlocklistEngine(buildFilter(["bad-host.info"]));
    expect((await run(e, "https://bad-host.info/anything")).length).toBe(1);
    expect((await run(e, "https://bad-host.info/")).length).toBe(1);
  });

  it("blocks the exact page for a path-level entry", async () => {
    const e = new BlocklistEngine(buildFilter(["https://shop.test/x/evil/login.php"]));
    expect((await run(e, "https://shop.test/x/evil/login.php")).length).toBe(1);
  });

  it("does NOT over-block other pages of a compromised host", async () => {
    const e = new BlocklistEngine(buildFilter(["https://shop.test/x/evil/login.php"]));
    expect(await run(e, "https://shop.test/")).toHaveLength(0);
    expect(await run(e, "https://shop.test/products")).toHaveLength(0);
  });

  it("stays silent on a clean URL", async () => {
    const e = new BlocklistEngine(buildFilter(["bad-host.info"]));
    expect(await run(e, "https://github.com/")).toHaveLength(0);
  });

  // isKnownLegitDomain > blocklist (décision utilisateur 2026-07-05): a curated
  // brand domain is never blocked, even if a poisoned feed inserted its key.
  it("never blocks a known-legit brand domain (runtime guard)", async () => {
    const e = new BlocklistEngine(buildFilter(["www.google.com"]));
    expect(await run(e, "https://www.google.com/anything")).toHaveLength(0);
  });

  it("never leaks data", () => {
    expect(new BlocklistEngine(buildFilter([])).mayLeakData).toBe(false);
  });
});
