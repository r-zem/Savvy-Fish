import type { Signal } from "../types.js";
import type { CertFacts } from "./types.js";

/**
 * Turn certificate facts into signals. Because this engine is gated — it only
 * runs on already-suspicious domains — these act as confirmation/escalation:
 * a young free-DV cert on a domain that already looks like a brand squat is the
 * difference between "caution" and "block".
 *
 * `leaked` records whether obtaining these facts sent data off-device (true on
 * the Chrome CT-logs path, false on the Firefox local path).
 */
export function scoreCert(f: CertFacts, leaked: boolean): Signal[] {
  const sigs: Signal[] = [];
  const push = (kind: string, severity: number, weight: number, detail: string) =>
    sigs.push({ engine: "cert", kind, severity, weight, detail, leaked });

  // Firefox-local strong signals.
  if (f.domainMismatch)
    push("cert.domain_mismatch", 0.85, 0.9, "Le certificat ne correspond pas au domaine visité");
  if (f.untrustedIssuer)
    push("cert.untrusted_issuer", 0.7, 0.8, "Chaîne de certification non fiable");

  // Certificate age — the signal browsers don't surface.
  const age = f.currentCertAgeDays;
  if (age != null) {
    if (age < 1) push("cert.newborn", 0.6, 0.7, "Certificat émis il y a moins de 24 h");
    else if (age < 7) push("cert.very_young", 0.45, 0.65, "Certificat émis il y a moins d'une semaine");
    else if (age < 30) push("cert.young", 0.25, 0.55, "Certificat émis il y a moins d'un mois");
  }

  if (f.firstSeenDays != null && f.firstSeenDays < 3)
    push("cert.new_domain", 0.4, 0.6, "Premier certificat du domaine émis il y a moins de 3 jours");

  if (f.isFreeDV)
    push("cert.free_dv", 0.2, 0.5, "Certificat DV gratuit (faible seul, s'ajoute à la suspicion)");

  if (f.reusedDomainCount != null && f.reusedDomainCount >= 10)
    push("cert.shared_infra", 0.5, 0.7, `Certificat partagé avec ${f.reusedDomainCount} autres domaines`);

  if (f.sanCount != null && f.sanCount > 50)
    push("cert.many_sans", 0.3, 0.55, `Certificat couvrant ${f.sanCount} domaines (SAN)`);

  return sigs;
}
