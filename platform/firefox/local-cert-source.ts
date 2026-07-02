import type { CertFacts, CertSource } from "../../core/cert/types.js";

// Firefox reads the live certificate of the connection the browser already
// made — no extra network request, so mayLeakData = false. The platform glue
// registers webRequest.onHeadersReceived with ["blocking", "securityInfo"] and
// calls browser.webRequest.getSecurityInfo(requestId, { certificateChain: true })
// for each request, caching the result by hostname for the engine to read.

const DAY = 86_400_000;

/** Minimal shape of Firefox's SecurityInfo (only the fields we use). */
export interface SecurityInfo {
  state?: "insecure" | "weak" | "broken" | "secure";
  isDomainMismatch?: boolean;
  isUntrusted?: boolean;
  certificates?: {
    issuer?: string;
    validity?: { start?: number | string; end?: number | string };
    subjectAltNames?: string[];
  }[];
}

/** Pure: convert Firefox SecurityInfo into shared CertFacts. Unit-tested. */
export function securityInfoToFacts(
  hostname: string,
  info: SecurityInfo | null | undefined,
  nowMs: number,
): CertFacts | null {
  if (!info) return null;
  if (info.state === "insecure") return { hostname, untrustedIssuer: true };

  const leaf = info.certificates?.[0];
  const startRaw = leaf?.validity?.start;
  const start = typeof startRaw === "string" ? Date.parse(startRaw) : startRaw;
  const ageDays =
    start != null && !Number.isNaN(start) ? Math.floor((nowMs - start) / DAY) : undefined;

  return {
    hostname,
    currentCertAgeDays: ageDays,
    issuer: leaf?.issuer,
    sanCount: leaf?.subjectAltNames?.length,
    domainMismatch: info.isDomainMismatch === true,
    untrustedIssuer: info.state === "broken" || info.isUntrusted === true,
  };
}

export class LocalCertSource implements CertSource {
  readonly name = "firefox-local";
  readonly mayLeakData = false;

  /** `cache` is populated by the onHeadersReceived listener, keyed by hostname. */
  constructor(
    private readonly cache: Map<string, SecurityInfo>,
    private readonly now: () => number = Date.now,
  ) {}

  async fetch(hostname: string): Promise<CertFacts | null> {
    return securityInfoToFacts(hostname, this.cache.get(hostname), this.now());
  }
}
