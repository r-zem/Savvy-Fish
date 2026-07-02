import type { CertFacts, CertSource } from "../core/cert/types.js";
import type { Platform } from "../core/engines/index.js";
import { CERT_FIXTURES } from "./cert-fixtures.js";

/**
 * Offline cert source for the eval. Returns canned facts and simulates the
 * platform's privacy behaviour: the Chrome path leaks (CT logs = network),
 * the Firefox path does not (local read).
 */
export class FixtureCertSource implements CertSource {
  readonly name: string;
  readonly mayLeakData: boolean;

  constructor(platform: Platform) {
    this.name = `fixture-${platform}`;
    this.mayLeakData = platform === "chrome";
  }

  async fetch(hostname: string): Promise<CertFacts | null> {
    const f = CERT_FIXTURES[hostname];
    return f ? { hostname, ...f } : null;
  }
}
