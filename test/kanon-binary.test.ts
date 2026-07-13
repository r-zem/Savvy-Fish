import { describe, it, expect } from "vitest";
import { encodeKanonBinary, KanonBinary, KanonBinaryConfirmer } from "../core/kanon/binary.js";
import { binaryKanonDeps } from "../core/kanon/artifacts.js";
import { KAnonymityBlocklist } from "../core/kanon/blocklist-kanon.js";
import { LocalConfirmer, type Confirmer } from "../core/kanon/confirmer.js";
import { sha256hex, prefixOf } from "../core/kanon/hash.js";
import { insertKeys, lookupKeys } from "../core/canonicalize.js";
import { buildEngines, KAnonBlocklistEngine } from "../core/engines/index.js";
import { evaluateUrl } from "../core/orchestrate.js";

const PB = 4;

async function feedHashes(feed: string[]): Promise<string[]> {
  const fulls: string[] = [];
  for (const entry of feed) for (const key of insertKeys(entry)) fulls.push(await sha256hex(key));
  return fulls;
}

describe("kanon binary format", () => {
  const h1 = "00112233445566778899aabbccddeeff".repeat(2); // 64 hex = full-hash width
  const h2 = "ffeeddccbbaa99887766554433221100".repeat(2);

  it("encode → parse round-trips header fields, dedups and sorts", () => {
    const bin = KanonBinary.parse(encodeKanonBinary([h2, h1, h2], PB, 8));
    expect(bin.count).toBe(2); // h2 dupliqué
    expect(bin.prefixBytes).toBe(PB);
    expect(bin.hashBytes).toBe(8);
    // Troncature à 8 octets + tri : h1 (00…) avant h2 (ff…).
    expect(bin.hashesForPrefix("00112233")).toEqual(["0011223344556677"]);
    expect(bin.hashesForPrefix("ffeeddcc")).toEqual(["ffeeddccbbaa9988"]);
  });

  it("has() answers the prefix filter, false on unknown or malformed hex", () => {
    const bin = KanonBinary.parse(encodeKanonBinary([h1], PB));
    expect(bin.has("00112233")).toBe(true);
    expect(bin.has("00112234")).toBe(false);
    expect(bin.has("")).toBe(false);
    expect(bin.has("zz112233")).toBe(false);
    expect(bin.has("0011223344556677aa")).toBe(false); // plus long que hashBytes
  });

  it("groups same-prefix entries under one prefix", () => {
    const sib = "00112233" + "0000000000000000000000000000000000000000000000000000000000".slice(0, 56);
    const bin = KanonBinary.parse(encodeKanonBinary([h1, sib], PB));
    expect(bin.count).toBe(2);
    expect(bin.hashesForPrefix("00112233")).toHaveLength(2);
  });

  it("rejects corrupt artifacts loudly", () => {
    expect(() => KanonBinary.parse(new Uint8Array([1, 2, 3]))).toThrow(/magic/);
    const good = encodeKanonBinary([h1], PB);
    expect(() => KanonBinary.parse(good.slice(0, good.length - 1))).toThrow(/taille/);
    const badVersion = good.slice();
    badVersion[4] = 9;
    expect(() => KanonBinary.parse(badVersion)).toThrow(/version/);
  });

  it("refuses weak parameters at encode time", () => {
    expect(() => encodeKanonBinary([h1], PB, 4)).toThrow(/hashBytes/); // sous le plancher de confirmation
    expect(() => encodeKanonBinary([h1], 12, 8)).toThrow(/prefixBytes/);
    expect(() => encodeKanonBinary(["abc"], PB)).toThrow(/invalide/);
  });
});

describe("k-anonymity over the binary artifact", () => {
  async function binDeps(feed: string[]) {
    return binaryKanonDeps(encodeKanonBinary(await feedHashes(feed), PB));
  }

  it("confirms a known-bad host, stays silent on clean URLs", async () => {
    const deps = await binDeps(["bad-host.info"]);
    const kb = new KAnonymityBlocklist(deps.prefixes, deps.confirmer, deps.prefixBytes);
    expect(await kb.test("https://bad-host.info/anything")).toEqual({ bad: true, queried: true });
    expect(await kb.test("https://github.com/")).toEqual({ bad: false, queried: false });
    expect(deps.confirmer.mayLeakData).toBe(false);
  });

  it("rejects a prefix collision by exact 8-byte confirmation (no FP)", async () => {
    // Entrée synthétique partageant les 4 octets de préfixe du hash d'une URL
    // propre mais divergeant dans la zone tronquée : le préfixe matche, la
    // confirmation exacte doit dire non.
    const cleanFull = await sha256hex(lookupKeys("https://totally-clean.example/")[0]!);
    const collided = cleanFull.slice(0, PB * 2) + cleanFull.slice(PB * 2).replace(/[0-9a-f]/, (c) => (c === "0" ? "1" : "0"));
    const deps = binaryKanonDeps(encodeKanonBinary([collided], PB));
    const kb = new KAnonymityBlocklist(deps.prefixes, deps.confirmer, deps.prefixBytes);
    const r = await kb.test("https://totally-clean.example/");
    expect(r.queried).toBe(true); // le préfixe a bien matché
    expect(r.bad).toBe(false); // mais la confirmation exacte a tranché
  });

  it("accepts truncated hashes from a LocalConfirmer too (startsWith path)", async () => {
    const full = await sha256hex(lookupKeys("https://bad-host.info/")[0]!);
    const prefix = prefixOf(full, PB);
    const kb = new KAnonymityBlocklist(
      new Set([prefix]),
      new LocalConfirmer({ [prefix]: [full.slice(0, 16)] }), // tronqué à 8 octets
      PB,
    );
    expect((await kb.test("https://bad-host.info/")).bad).toBe(true);
  });

  it("never confirms on hashes shorter than 8 bytes (hostile/buggy confirmer)", async () => {
    const full = await sha256hex(lookupKeys("https://bad-host.info/")[0]!);
    const prefix = prefixOf(full, PB);
    const prefixOnly: Confirmer = { mayLeakData: true, async confirm() { return [prefix]; } };
    const kb = new KAnonymityBlocklist(new Set([prefix]), prefixOnly, PB);
    const r = await kb.test("https://bad-host.info/");
    expect(r.queried).toBe(true);
    expect(r.bad).toBe(false); // une réponse réduite au préfixe ne « confirme » rien
  });

  it("wires buildEngines end-to-end: block, zero leak", async () => {
    const engines = buildEngines("chrome", { kanon: await binDeps(["bad-host.info"]) });
    expect(engines.some((e) => e instanceof KAnonBlocklistEngine)).toBe(true);
    const verdict = await evaluateUrl("https://bad-host.info/login", engines);
    expect(verdict.level).toBe("block");
    expect(verdict.signals.some((s) => s.kind === "blocklist.feed_match")).toBe(true);
    expect(verdict.leaked).toBe(false);
  });
});
