import type { CertFacts } from "../core/cert/types.js";

// Canned cert facts so the eval exercises the cert engine without any network.
// In production the facts come from crt.sh (Chrome) or getSecurityInfo (Firefox);
// here they are fixed per suspicious hostname. Only suspicious domains have
// fixtures — the gate means the cert engine never runs on the legit ones anyway.

export const CERT_FIXTURES: Record<string, Partial<CertFacts>> = {
  "microsoft-account-verify.com": { currentCertAgeDays: 0, firstSeenDays: 0, issuer: "R3", isFreeDV: true },
  "secure-paypal.com": { currentCertAgeDays: 2, firstSeenDays: 2, issuer: "R3", isFreeDV: true },
  "appleid-login.com": { currentCertAgeDays: 1, firstSeenDays: 1, issuer: "E1", isFreeDV: true },
  "amazon-prize-winner.com": { currentCertAgeDays: 5, issuer: "ZeroSSL", isFreeDV: true },
  "netflix-billing-update.com": { currentCertAgeDays: 12, issuer: "R3", isFreeDV: true },
  "paypa1-secure-login.com": { currentCertAgeDays: 1, isFreeDV: true },
};
