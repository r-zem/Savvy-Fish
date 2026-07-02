import { describe, it, expect } from "vitest";
import { scoreCert } from "../core/cert/score-cert.js";
import { parseCrtShResponse } from "../core/cert/ct-source.js";
import { securityInfoToFacts } from "../platform/firefox/local-cert-source.js";

const kinds = (s: { kind: string }[]) => s.map((x) => x.kind);

describe("scoreCert", () => {
  it("flags a newborn certificate", () => {
    expect(kinds(scoreCert({ hostname: "x", currentCertAgeDays: 0 }, false))).toContain("cert.newborn");
  });
  it("flags a Firefox domain mismatch strongly", () => {
    const sigs = scoreCert({ hostname: "x", domainMismatch: true }, false);
    expect(sigs[0]!.kind).toBe("cert.domain_mismatch");
    expect(sigs[0]!.severity).toBeGreaterThan(0.8);
  });
  it("treats free DV as a weak standalone signal", () => {
    const sigs = scoreCert({ hostname: "x", isFreeDV: true }, false);
    expect(sigs).toHaveLength(1);
    expect(sigs[0]!.severity).toBeLessThan(0.3);
  });
  it("propagates the leaked flag", () => {
    expect(scoreCert({ hostname: "x", currentCertAgeDays: 0 }, true)[0]!.leaked).toBe(true);
    expect(scoreCert({ hostname: "x", currentCertAgeDays: 0 }, false)[0]!.leaked).toBe(false);
  });
  it("says nothing about an old, unremarkable cert", () => {
    expect(scoreCert({ hostname: "x", currentCertAgeDays: 400 }, false)).toHaveLength(0);
  });
});

describe("parseCrtShResponse", () => {
  const now = Date.parse("2026-01-10T00:00:00Z");
  it("derives age, first-seen, issuer and free-DV from CT entries", () => {
    const entries = [
      { not_before: "2026-01-09T00:00:00", issuer_name: "C=US, O=Let's Encrypt, CN=R3", name_value: "evil.test\nwww.evil.test" },
      { not_before: "2026-01-01T00:00:00", issuer_name: "C=US, O=Let's Encrypt, CN=R3", name_value: "evil.test" },
    ];
    const f = parseCrtShResponse("evil.test", entries, now)!;
    expect(f.currentCertAgeDays).toBe(1);
    expect(f.firstSeenDays).toBe(9);
    expect(f.isFreeDV).toBe(true);
    expect(f.sanCount).toBe(2);
  });
  it("returns null for a non-array response", () => {
    expect(parseCrtShResponse("x", { error: "nope" }, now)).toBeNull();
  });
});

describe("securityInfoToFacts", () => {
  const now = Date.parse("2026-01-10T00:00:00Z");
  it("converts a Firefox SecurityInfo into facts", () => {
    const f = securityInfoToFacts(
      "evil.test",
      {
        state: "secure",
        isDomainMismatch: true,
        certificates: [{ issuer: "CN=R3", validity: { start: Date.parse("2026-01-09T00:00:00Z") }, subjectAltNames: ["evil.test"] }],
      },
      now,
    )!;
    expect(f.currentCertAgeDays).toBe(1);
    expect(f.domainMismatch).toBe(true);
    expect(f.sanCount).toBe(1);
  });
  it("marks an insecure connection as untrusted", () => {
    expect(securityInfoToFacts("x", { state: "insecure" }, now)!.untrustedIssuer).toBe(true);
  });
});
