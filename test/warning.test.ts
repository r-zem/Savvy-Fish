import { describe, it, expect } from "vitest";
import {
  pickPrimarySignal,
  reasonText,
  buildWarningUrl,
  warningParams,
} from "../platform/shared/warning.js";
import type { Signal, Verdict } from "../core/types.js";

function sig(kind: string, engine: string, severity: number, weight: number, detail = ""): Signal {
  return { engine, kind, severity, weight, detail };
}

function verdict(url: string, signals: Signal[], userAllowlisted?: boolean): Verdict {
  return { url, level: "block", score: 0.9, signals, leaked: false, userAllowlisted };
}

describe("interstitial glue (platform/shared/warning.ts)", () => {
  it("pickPrimarySignal ignores zero-severity markers and takes the strongest", () => {
    const signals = [
      sig("cert.lookup", "cert", 0, 0, "network marker"), // bookkeeping only
      sig("lookalike.combosquat", "lookalike", 0.7, 0.8),
      sig("blocklist.feed_match", "blocklist", 0.95, 0.95),
    ];
    expect(pickPrimarySignal(signals)?.kind).toBe("blocklist.feed_match");
    expect(pickPrimarySignal([sig("cert.lookup", "cert", 0, 0)])).toBeUndefined();
  });

  it("reasonText gives jargon-free lines per family and falls back to detail", () => {
    expect(reasonText(sig("blocklist.feed_match", "blocklist", 0.95, 0.95))).toMatch(/base de sites/i);
    expect(reasonText(sig("lookalike.homoglyph", "lookalike", 0.9, 0.85))).toMatch(/imite une marque/i);
    expect(reasonText(sig("ml.lookalike", "ml-lookalike", 0.6, 0.85))).toMatch(/analyse automatique/i);
    expect(reasonText(sig("ml.url", "ml-url-lookalike", 0.6, 0.8))).toMatch(/adresse de cette page/i);
    expect(reasonText(sig("dom.password_form_foreign", "dom-signals", 0.7, 0.8))).toMatch(/formulaire de connexion/i);
    expect(reasonText(sig("dom.brand_title", "dom-signals", 0.5, 0.8))).toMatch(/titre de la page/i);
    // an unmapped cert kind still gets a cert-level line, not the raw kind
    expect(reasonText(sig("cert.newborn", "cert", 0.6, 0.7))).toMatch(/certificat/i);
    // fully unknown engine/kind -> the signal's own detail
    expect(reasonText(sig("weird.kind", "weird", 0.5, 0.5, "phrase brute lisible"))).toBe("phrase brute lisible");
    expect(reasonText(undefined)).toMatch(/hameçonnage/i);
  });

  it("warningParams derives the registrable domain from the blocked URL", () => {
    const v = verdict("https://account-security-check.info/verify", [
      sig("blocklist.feed_match", "blocklist", 0.95, 0.95),
    ]);
    const p = warningParams(v);
    expect(p.domain).toBe("account-security-check.info");
    expect(p.allowlisted).toBe(false);
    expect(p.reason).toMatch(/base de sites/i);
    expect(p.blocklisted).toBe(true); // a blocklist match -> reinforced override path
  });

  it("blocklisted flags the certainty match; a pure suspicion block does not", () => {
    const bl = warningParams(verdict("https://x.test/", [sig("blocklist.feed_match", "blocklist", 0.95, 0.95)]));
    expect(bl.blocklisted).toBe(true);
    const susp = warningParams(verdict("https://x.test/", [sig("lookalike.typosquat", "lookalike", 0.9, 0.85)]));
    expect(susp.blocklisted).toBe(false);
    // A zero-severity kanon marker must NOT count as a blocklist block.
    const marker = warningParams(verdict("https://x.test/", [
      sig("lookalike.typosquat", "lookalike", 0.9, 0.85),
      sig("blocklist.kanon_query", "blocklist", 0, 0),
    ]));
    expect(marker.blocklisted).toBe(false);
  });

  it("buildWarningUrl encodes everything into the query string, flags allowlisted", () => {
    const base = "chrome-extension://abc/ui/warning.html";
    const v = verdict("https://account-security-check.info/verify",
      [sig("blocklist.feed_match", "blocklist", 0.95, 0.95)], true);
    const out = new URL(buildWarningUrl(base, v));
    expect(out.pathname).toBe("/ui/warning.html");
    expect(out.searchParams.get("url")).toBe("https://account-security-check.info/verify");
    expect(out.searchParams.get("domain")).toBe("account-security-check.info");
    expect(out.searchParams.get("allowlisted")).toBe("1");
    expect(out.searchParams.get("blocklisted")).toBe("1");
    expect(out.searchParams.get("reason")).toMatch(/base de sites/i);
  });
});
