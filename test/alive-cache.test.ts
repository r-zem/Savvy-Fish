import { describe, expect, it } from "vitest";
import {
  parseAliveCache,
  serializeAliveCache,
  hostsToCheck,
  seedAliveCache,
  type AliveCache,
} from "../tools/alive-cache.js";

describe("alive-cache (mémoire incrémentale de l'alive-check)", () => {
  it("round-trip parse/serialize, trié par hôte", () => {
    const cache: AliveCache = new Map([
      ["b.example.com", { verdict: "dead" as const, checkedAt: 1751700000 }],
      ["a.example.com", { verdict: "alive" as const, checkedAt: 1751700001 }],
      ["c.example.com", { verdict: "uncertain" as const, checkedAt: 0 }],
    ]);
    const text = serializeAliveCache(cache);
    expect(text).toBe(
      "a.example.com\talive\t1751700001\n" +
      "b.example.com\tdead\t1751700000\n" +
      "c.example.com\tuncertain\t0\n",
    );
    const back = parseAliveCache(text);
    expect(back.size).toBe(3);
    expect(back.get("b.example.com")).toEqual({ verdict: "dead", checkedAt: 1751700000 });
  });

  it("parse ignore les lignes vides, commentaires et verdicts inconnus", () => {
    const back = parseAliveCache(
      "# commentaire\n\nx.com\talive\t12\ny.com\tzombie\t12\nz.com\tdead\tpas-un-nombre\n",
    );
    expect([...back.keys()]).toEqual(["x.com", "z.com"]);
    expect(back.get("z.com")!.checkedAt).toBe(0);
  });

  it("hostsToCheck : par défaut seuls les hôtes jamais vus ; FULL = tous", () => {
    const cache = parseAliveCache("known.com\tdead\t12\n");
    const union = ["known.com", "new.com"];
    expect(hostsToCheck(union, cache, false)).toEqual(["new.com"]);
    expect(hostsToCheck(union, cache, true)).toEqual(["known.com", "new.com"]);
  });

  it("seedAliveCache : présent au seed = alive, absent = dead, l'existant prime", () => {
    const cache = parseAliveCache("already.com\tuncertain\t99\n");
    const { seededAlive, seededDead } = seedAliveCache(
      ["already.com", "kept.com", "gone.com"],
      new Set(["kept.com", "already.com"]),
      cache,
    );
    expect(seededAlive).toBe(1);
    expect(seededDead).toBe(1);
    expect(cache.get("already.com")).toEqual({ verdict: "uncertain", checkedAt: 99 }); // non écrasé
    expect(cache.get("kept.com")).toEqual({ verdict: "alive", checkedAt: 0 });
    expect(cache.get("gone.com")).toEqual({ verdict: "dead", checkedAt: 0 });
  });
});
