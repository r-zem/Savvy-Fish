import type { Engine, NormalizedTarget, Signal } from "../types.js";
import type { CertSource } from "../cert/types.js";
import { scoreCert } from "../cert/score-cert.js";

/**
 * PHASE 3. Gated certificate engine. Runs only after cheaper local engines have
 * already raised suspicion (enforced by the orchestrator), so a clean-looking
 * domain never triggers a cert lookup.
 *
 * The fetching is delegated to a platform CertSource:
 *   - Chrome:  CtLogCertSource (queries crt.sh -> hostname leaves the device)
 *   - Firefox: LocalCertSource (reads the live cert via getSecurityInfo -> local)
 *
 * On the leaking (Chrome) path the engine emits a zero-severity `cert.lookup`
 * marker so the privacy budget counts the network call even when the cert
 * itself turns up nothing notable.
 */
export class CertEngine implements Engine {
  readonly name = "cert";
  readonly gatedBySuspicion = true;
  readonly bypassableByAllowlist = true; // suspicion engine: user can silence it
  readonly mayLeakData: boolean;

  constructor(private readonly source: CertSource) {
    this.mayLeakData = source.mayLeakData;
  }

  async analyze(target: NormalizedTarget): Promise<Signal[]> {
    const facts = await this.source.fetch(target.hostname);
    const signals: Signal[] = facts ? scoreCert(facts, this.mayLeakData) : [];

    if (this.mayLeakData) {
      signals.unshift({
        engine: this.name,
        kind: "cert.lookup",
        severity: 0,
        weight: 0,
        detail: `Vérification des CT logs pour ${target.hostname} (requête réseau)`,
        leaked: true,
      });
    }
    return signals;
  }
}
