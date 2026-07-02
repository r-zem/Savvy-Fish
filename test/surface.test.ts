import { describe, it, expect } from "vitest";
import { badgeForVerdict, verdictReason, surfaceQuery } from "../platform/shared/surface.js";
import type { Signal, Verdict } from "../core/types.js";

function sig(kind: string, engine: string, severity: number, weight: number, detail = ""): Signal {
  return { engine, kind, severity, weight, detail };
}
function verdict(url: string, level: Verdict["level"], signals: Signal[], userAllowlisted?: boolean): Verdict {
  return { url, level, score: 0.5, signals, leaked: false, userAllowlisted };
}

describe("non-blocking surfaces glue (platform/shared/surface.ts)", () => {
  it("badgeForVerdict is green/orange/red per level", () => {
    expect(badgeForVerdict("ok").color).toBe("#16a34a");
    expect(badgeForVerdict("caution").color).toBe("#f59e0b");
    expect(badgeForVerdict("block").color).toBe("#dc2626");
    expect(badgeForVerdict("caution").text).toBe("!");
  });

  it("verdictReason surfaces the dominant signal in plain language", () => {
    const v = verdict("https://x-secure-paypal.co/login", "caution", [
      sig("lookalike.combosquat", "lookalike", 0.7, 0.8),
    ]);
    expect(verdictReason(v)).toMatch(/marque connue/i);
  });

  it("verdictReason is empty on a clean ok verdict (no phishing wording)", () => {
    expect(verdictReason(verdict("https://example.com/", "ok", []))).toBe("");
  });

  it("surfaceQuery encodes level, registrable domain and allowlisted", () => {
    const v = verdict("https://foo.bar.example.com/x", "caution", [
      sig("ml.lookalike", "ml-lookalike", 0.6, 0.85),
    ]);
    const q = new URLSearchParams(surfaceQuery(v, false));
    expect(q.get("level")).toBe("caution");
    expect(q.get("domain")).toBe("example.com");
    expect(q.get("allowlisted")).toBe("0");
    expect(q.get("reason")).toMatch(/analyse automatique/i);
  });

  it("surfaceQuery marks allowlisted when the flag OR the verdict says so", () => {
    const v = verdict("https://approved.com/x", "block", [sig("blocklist.feed_match", "blocklist", 0.95, 0.95)], true);
    expect(new URLSearchParams(surfaceQuery(v, false)).get("allowlisted")).toBe("1");
  });
});
