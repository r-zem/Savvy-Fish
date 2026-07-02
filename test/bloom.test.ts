import { describe, it, expect } from "vitest";
import { BloomFilter } from "../core/bloom.js";
import { canonicalKeys, insertKeys, lookupKeys } from "../core/canonicalize.js";

describe("BloomFilter", () => {
  it("has no false negatives", () => {
    const f = BloomFilter.optimal(1000, 0.001);
    const present = Array.from({ length: 500 }, (_, i) => `https://bad${i}.example/x`);
    for (const k of present) f.add(k);
    for (const k of present) expect(f.test(k)).toBe(true);
  });

  it("keeps false positives near the configured rate", () => {
    const f = BloomFilter.optimal(2000, 0.001);
    for (let i = 0; i < 2000; i++) f.add(`https://bad${i}.example/`);
    let fp = 0;
    const trials = 20000;
    for (let i = 0; i < trials; i++) if (f.test(`https://clean${i}.example/`)) fp++;
    expect(fp / trials).toBeLessThan(0.01); // comfortably above the 0.1% target
  });

  it("survives a serialize/deserialize round-trip", () => {
    const f = BloomFilter.optimal(100, 0.001);
    f.add("https://evil.example/login");
    const g = BloomFilter.deserialize(f.serialize());
    expect(g.test("https://evil.example/login")).toBe(true);
    expect(g.m).toBe(f.m);
    expect(g.k).toBe(f.k);
  });
});

describe("canonicalization", () => {
  it("splits a URL into full / hostPath / host keys", () => {
    const k = canonicalKeys("https://Evil.COM:443/Path?x=1#frag")!;
    expect(k.host).toBe("evil.com");
    expect(k.hostPath).toBe("evil.com/Path");
    expect(k.full).toBe("evil.com/Path?x=1");
  });

  it("inserts host-level entries as a bare host", () => {
    expect(insertKeys("bad-domain.xyz")).toEqual(["bad-domain.xyz"]);
  });

  it("inserts path-level entries without the bare host (no over-block)", () => {
    const keys = insertKeys("https://legit.test/wp/evil/login.php");
    expect(keys).not.toContain("legit.test");
    expect(keys).toContain("legit.test/wp/evil/login.php");
  });

  it("lookup checks all three granularities", () => {
    expect(lookupKeys("https://legit.test/wp/evil/login.php")).toEqual([
      "legit.test/wp/evil/login.php",
      "legit.test/wp/evil/login.php",
      "legit.test",
    ]);
  });
});
