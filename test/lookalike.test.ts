import { describe, it, expect } from "vitest";
import { LookalikeEngine } from "../core/engines/lookalike.js";
import { normalize } from "../core/normalize.js";
import type { Signal } from "../core/types.js";

const engine = new LookalikeEngine();

async function run(url: string): Promise<Signal[]> {
  return engine.analyze(normalize(url));
}
function kinds(signals: Signal[]): string[] {
  return signals.map((s) => s.kind);
}

describe("LookalikeEngine — detections", () => {
  it("flags homoglyph squats (Cyrillic)", async () => {
    expect(kinds(await run("https://xn--pypal-4ve.com/"))).toContain("lookalike.homoglyph");
  });
  it("flags visual digit squats (paypa1 -> paypal)", async () => {
    expect(kinds(await run("https://paypa1-secure-login.com/"))).toContain("lookalike.homoglyph");
  });
  it("flags rn->m squats (rncrosoft -> microsoft)", async () => {
    expect(kinds(await run("https://rncrosoft.com/"))).toContain("lookalike.typosquat");
  });
  it("flags deletion and transposition typos", async () => {
    expect((await run("https://gogle.com/")).length).toBeGreaterThan(0);
    expect((await run("https://googel.com/")).length).toBeGreaterThan(0);
  });
  it("flags a brand sitting in an unrelated subdomain", async () => {
    expect(kinds(await run("https://paypal.com.account-verify.ru/"))).toContain("lookalike.subdomain_brand");
  });
  it("flags combosquats (brand + affix/lure)", async () => {
    expect(kinds(await run("https://amazon-prize-winner.com/"))).toContain("lookalike.combosquat");
    expect(kinds(await run("https://secure-paypal.com/"))).toContain("lookalike.combosquat");
  });
});

describe("LookalikeEngine — non-detections (precision)", () => {
  it("never flags a known-legit brand domain", async () => {
    expect(await run("https://paypal.com/")).toHaveLength(0);
    expect(await run("https://accounts.google.com/signin")).toHaveLength(0);
  });
  it("does not raise a flagging-level signal on a benign brand mention", async () => {
    const signals = await run("https://apple-orchard-tours.com/");
    // At most an informational "brand_mention", never a high-severity match.
    expect(signals.every((s) => s.severity <= 0.2)).toBe(true);
  });
  it("does not flag a legit IDN (münchen.de)", async () => {
    expect(await run("https://xn--mnchen-3ya.de/")).toHaveLength(0);
  });
  it("does not flag unrelated domains", async () => {
    expect(await run("https://wikipedia.org/")).toHaveLength(0);
    expect(await run("https://github.com/")).toHaveLength(0);
  });
});
