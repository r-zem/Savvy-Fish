// Persistent per-host verdict cache for tools/alive-check.ts. One line per host:
//   host<TAB>verdict<TAB>checkedAt   (epoch seconds; 0 = imported, date unknown)
// The cache is what makes the alive-check INCREMENTAL: a normal run only
// resolves hosts it has never seen (new feed entries); re-resolving the whole
// accumulated union stays an explicit command (FULL=1 in alive-check).

export type AliveVerdict = "alive" | "dead" | "uncertain";
export interface AliveEntry {
  verdict: AliveVerdict;
  checkedAt: number;
}
export type AliveCache = Map<string, AliveEntry>;

const VERDICTS = new Set(["alive", "dead", "uncertain"]);

export function parseAliveCache(text: string): AliveCache {
  const cache: AliveCache = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith("#")) continue;
    const [host, verdict, at] = line.split("\t");
    if (!host || !verdict || !VERDICTS.has(verdict)) continue;
    const checkedAt = Number(at);
    cache.set(host, {
      verdict: verdict as AliveVerdict,
      checkedAt: Number.isFinite(checkedAt) ? checkedAt : 0,
    });
  }
  return cache;
}

export function serializeAliveCache(cache: AliveCache): string {
  const hosts = [...cache.keys()].sort();
  let out = "";
  for (const h of hosts) {
    const e = cache.get(h)!;
    out += `${h}\t${e.verdict}\t${e.checkedAt}\n`;
  }
  return out;
}

/** Hosts the current run must resolve: all of them (full) or only the never-seen ones. */
export function hostsToCheck(unionHosts: Iterable<string>, cache: AliveCache, full: boolean): string[] {
  const out: string[] = [];
  for (const h of unionHosts) if (full || !cache.has(h)) out.push(h);
  return out;
}

/**
 * One-shot import of a previous FULL alive-check (its OUT file) into the cache:
 * a union host present in the seed = alive, absent = dead. Only valid if the
 * seed file was produced from the CURRENT feeds (otherwise genuinely new
 * entries would be recorded dead). Existing cache entries always win.
 */
export function seedAliveCache(
  unionHosts: Iterable<string>,
  seedHosts: Set<string>,
  cache: AliveCache,
): { seededAlive: number; seededDead: number } {
  let seededAlive = 0;
  let seededDead = 0;
  for (const h of unionHosts) {
    if (cache.has(h)) continue;
    if (seedHosts.has(h)) {
      cache.set(h, { verdict: "alive", checkedAt: 0 });
      seededAlive++;
    } else {
      cache.set(h, { verdict: "dead", checkedAt: 0 });
      seededDead++;
    }
  }
  return { seededAlive, seededDead };
}
