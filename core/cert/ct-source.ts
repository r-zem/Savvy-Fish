import type { CertFacts, CertSource } from "./types.js";

const DAY = 86_400_000;
const FREE_DV = /let'?s encrypt|zerossl|google trust|buypass|\bR1[0-3]\b|\bE[1-9]\b/i;

interface CrtShEntry {
  not_before?: string;
  issuer_name?: string;
  name_value?: string;
}

/** Pure: derive cert facts from a crt.sh JSON response. Unit-tested offline. */
export function parseCrtShResponse(
  hostname: string,
  entries: unknown,
  nowMs: number,
): CertFacts | null {
  if (!Array.isArray(entries)) return null;
  const rows = entries as CrtShEntry[];
  const dates = rows
    .map((e) => Date.parse(e.not_before ?? ""))
    .filter((n) => !Number.isNaN(n));
  if (dates.length === 0) return { hostname };

  const firstSeen = Math.min(...dates);
  const latest = Math.max(...dates);
  const latestRow = rows.find((e) => Date.parse(e.not_before ?? "") === latest);
  const issuer = latestRow?.issuer_name ?? rows[0]?.issuer_name;

  const sans = new Set<string>();
  for (const e of rows) {
    for (const nm of String(e.name_value ?? "").split(/\s+/)) {
      if (nm) sans.add(nm.toLowerCase());
    }
  }

  return {
    hostname,
    currentCertAgeDays: Math.floor((nowMs - latest) / DAY),
    firstSeenDays: Math.floor((nowMs - firstSeen) / DAY),
    issuer,
    isFreeDV: issuer ? FREE_DV.test(issuer) : undefined,
    sanCount: sans.size,
  };
}

/**
 * Queries Certificate Transparency logs (crt.sh) by hostname. The hostname
 * leaves the device, so mayLeakData = true — which is why the orchestrator only
 * lets this run on already-suspicious domains.
 */
export class CtLogCertSource implements CertSource {
  readonly name = "ct-logs";
  readonly mayLeakData = true;

  constructor(private readonly now: () => number = Date.now) {}

  async fetch(hostname: string): Promise<CertFacts | null> {
    try {
      const res = await fetch(
        `https://crt.sh/?q=${encodeURIComponent(hostname)}&output=json`,
        { headers: { accept: "application/json" } },
      );
      if (!res.ok) return null;
      return parseCrtShResponse(hostname, await res.json(), this.now());
    } catch {
      return null;
    }
  }
}
