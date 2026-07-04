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

// Correctif FP (tâche 6) : un subdomain_brand seul ne suffit plus à bloquer.
// Block (0.9×0.85 = 0.765 ≥ 0.75) exige un 2e indice de tromperie ; sinon
// caution (registrable inconnu) ou info (registrable populaire).
describe("LookalikeEngine — brand in subdomain, tiered severity", () => {
  const popular = new LookalikeEngine(new Set(["stackexchange.com", "fandom.com"]));
  const contribution = (s: Signal) => s.severity * s.weight;

  async function runPopular(url: string): Promise<Signal[]> {
    return popular.analyze(normalize(url));
  }

  it("no longer flags a brand subdomain of a popular registrable (apple.stackexchange.com)", async () => {
    for (const url of ["https://apple.stackexchange.com/", "https://netflix.fandom.com/"]) {
      const signals = await runPopular(url);
      // Info at most: below the caution threshold (0.4) and the privacy gate (0.35).
      expect(signals.every((s) => contribution(s) < 0.35)).toBe(true);
    }
  });

  it("still blocks on a suspicious sibling token (paypal.com.account-verify.ru)", async () => {
    const signals = await runPopular("https://paypal.com.account-verify.ru/");
    expect(signals.some((s) => s.kind === "lookalike.subdomain_brand" && contribution(s) >= 0.75)).toBe(true);
  });

  it("still blocks on a faked FQDN even without a suspicious sibling (paypal.com.evil.ru)", async () => {
    const signals = await runPopular("https://paypal.com.evil.ru/");
    expect(signals.some((s) => s.kind === "lookalike.subdomain_brand" && contribution(s) >= 0.75)).toBe(true);
  });

  it("degrades to caution-alone on an unknown registrable with no other cue", async () => {
    const signals = await runPopular("https://paypal.mon-petit-blog.xyz/");
    const s = signals.find((x) => x.kind === "lookalike.subdomain_brand");
    expect(s).toBeDefined();
    expect(contribution(s!)).toBeGreaterThanOrEqual(0.4); // caution banner
    expect(contribution(s!)).toBeLessThan(0.75); // but never block alone
  });

  it("popular registrable + deception cue caps at caution (non-PSL subdomain hosts get abused)", async () => {
    const signals = await runPopular("https://paypal.com.login.stackexchange.com/");
    const s = signals.find((x) => x.kind === "lookalike.subdomain_brand");
    expect(s).toBeDefined();
    expect(contribution(s!)).toBeGreaterThanOrEqual(0.4); // banner + ML corroboration stay alive
    expect(contribution(s!)).toBeLessThan(0.75); // but no block on a popular registrable
  });

  it("treats a subdomain homoglyph on a popular registrable as benign too", async () => {
    // The owner of a popular registrable controls its subdomains: no deception
    // a phisher could exploit (the browser still shows the real registrable).
    const signals = await runPopular("https://xn--pypal-4ve.stackexchange.com/");
    expect(signals.every((s) => contribution(s) < 0.35)).toBe(true);
  });

  it("without a popular list, an unknown registrable still caps at caution", async () => {
    const signals = await run("https://apple.some-unknown-forum.net/");
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((s) => contribution(s) < 0.75)).toBe(true);
  });
});
