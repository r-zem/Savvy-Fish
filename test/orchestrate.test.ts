import { describe, it, expect } from "vitest";
import { evaluateUrl } from "../core/orchestrate.js";
import type { Allowlist, Engine, NormalizedTarget, Signal } from "../core/types.js";

function makeEngine(
  name: string,
  opts: {
    gated?: boolean;
    bypassable?: boolean;
    signals?: Signal[];
    spy?: () => void;
  } = {},
): Engine {
  return {
    name,
    gatedBySuspicion: opts.gated,
    bypassableByAllowlist: !!opts.bypassable,
    mayLeakData: !!opts.gated,
    async analyze(_t: NormalizedTarget): Promise<Signal[]> {
      opts.spy?.();
      return opts.signals ?? [];
    },
  };
}

/** Allowlist stub: the given registrable domains are vouched for (ordinary tier). */
function allowing(...domains: string[]): Allowlist {
  const set = new Set(domains);
  return { has: (d) => set.has(d) };
}

/** Allowlist stub: the given domains are force-trusted (reinforced override —
 *  silences the blocklist too; override implies ordinary trust). */
function overriding(...domains: string[]): Allowlist {
  const set = new Set(domains);
  return { has: (d) => set.has(d), hasBlocklistOverride: (d) => set.has(d) };
}

const strong: Signal = { engine: "x", kind: "x", severity: 0.9, weight: 0.9, detail: "" };

describe("privacy gate", () => {
  it("does NOT run a gated engine when open engines find nothing", async () => {
    let ran = false;
    const engines = [
      makeEngine("open", { signals: [] }),
      makeEngine("gated", { gated: true, spy: () => (ran = true) }),
    ];
    await evaluateUrl("https://example.com/", engines);
    expect(ran).toBe(false);
  });

  it("DOES run a gated engine once suspicion clears the gate", async () => {
    let ran = false;
    const engines = [
      makeEngine("open", { signals: [strong] }),
      makeEngine("gated", { gated: true, spy: () => (ran = true) }),
    ];
    await evaluateUrl("https://example.com/", engines);
    expect(ran).toBe(true);
  });

  it("a throwing engine never breaks the verdict", async () => {
    const boom: Engine = {
      name: "boom",
      mayLeakData: false,
      bypassableByAllowlist: true,
      async analyze() {
        throw new Error("boom");
      },
    };
    const v = await evaluateUrl("https://example.com/", [boom]);
    expect(v.level).toBe("ok");
  });
});

describe("allowlist — asymmetric bypass", () => {
  // Suspicion engine (bypassable) vs certainty engine (blocklist, not bypassable).
  const suspicion = (spy?: () => void) =>
    makeEngine("lookalike", { bypassable: true, signals: [strong], spy });
  const blocklist = (signals: Signal[], spy?: () => void) =>
    makeEngine("blocklist", { bypassable: false, signals, spy });

  it("allowlisted domain: a would-be blocking suspicion signal is silenced -> ok", async () => {
    let ran = false;
    const engines = [suspicion(() => (ran = true)), blocklist([])];
    const v = await evaluateUrl("https://example.com/", engines, undefined, allowing("example.com"));
    expect(v.level).toBe("ok");
    expect(ran).toBe(false); // the suspicion engine was skipped entirely
    expect(v.userAllowlisted).toBe(true);
  });

  it("allowlisted domain still hitting the blocklist -> block AND userAllowlisted", async () => {
    let suspicionRan = false;
    const engines = [suspicion(() => (suspicionRan = true)), blocklist([strong])];
    const v = await evaluateUrl("https://example.com/", engines, undefined, allowing("example.com"));
    expect(v.level).toBe("block");
    expect(v.userAllowlisted).toBe(true);
    expect(suspicionRan).toBe(false); // certainty engine ran, suspicion engine did not
  });

  it("non-allowlisted domain: flow is identical to no allowlist at all", async () => {
    const build = () => [suspicion(), blocklist([])];
    const withList = await evaluateUrl("https://example.com/", build(), undefined, allowing("other.com"));
    const withoutList = await evaluateUrl("https://example.com/", build());
    // Same verdict, and no userAllowlisted marker leaks in.
    expect(withList.level).toBe(withoutList.level);
    expect(withList.score).toBe(withoutList.score);
    expect(withList.userAllowlisted).toBeUndefined();
    expect(withoutList.userAllowlisted).toBeUndefined();
  });
});

describe("familiar-domain fast path (P3)", () => {
  const suspicion = (spy?: () => void) =>
    makeEngine("lookalike", { bypassable: true, signals: [strong], spy });
  const blocklist = (signals: Signal[], spy?: () => void) =>
    makeEngine("blocklist", { bypassable: false, signals, spy });
  const popular = new Set(["example.com"]);

  it("popular registrable: suspicion engines are skipped entirely -> ok, no marker", async () => {
    let ran = false;
    const engines = [suspicion(() => (ran = true)), blocklist([])];
    const v = await evaluateUrl("https://example.com/", engines, undefined, undefined, popular);
    expect(v.level).toBe("ok");
    expect(ran).toBe(false);
    // Unlike the allowlist, familiarity leaves no trace on the verdict.
    expect(v.userAllowlisted).toBeUndefined();
  });

  it("matches on the registrable domain, so subdomains are fast-pathed too", async () => {
    let ran = false;
    const engines = [suspicion(() => (ran = true)), blocklist([])];
    const v = await evaluateUrl("https://login.mail.example.com/x", engines, undefined, undefined, popular);
    expect(v.level).toBe("ok");
    expect(ran).toBe(false);
  });

  it("compromised popular site: the certainty engine still blocks (asymmetry)", async () => {
    let suspicionRan = false;
    let blocklistRan = false;
    const engines = [
      suspicion(() => (suspicionRan = true)),
      blocklist([strong], () => (blocklistRan = true)),
    ];
    const v = await evaluateUrl("https://example.com/hacked", engines, undefined, undefined, popular);
    expect(v.level).toBe("block");
    expect(blocklistRan).toBe(true);
    expect(suspicionRan).toBe(false);
    expect(v.userAllowlisted).toBeUndefined(); // familiarity is NOT a user choice
  });

  it("non-popular registrable: flow is identical to no popular set at all", async () => {
    const build = () => [suspicion(), blocklist([])];
    const withSet = await evaluateUrl("https://paypa1-login.net/", build(), undefined, undefined, popular);
    const withoutSet = await evaluateUrl("https://paypa1-login.net/", build());
    expect(withSet.level).toBe(withoutSet.level);
    expect(withSet.score).toBe(withoutSet.score);
  });

  it("a gated suspicion engine (cert) is skipped too, even under high prior", async () => {
    let certRan = false;
    const engines = [
      // Non-bypassable open engine raising suspicion past the gate...
      blocklist([strong]),
      // ...must still not wake a bypassable gated engine on a popular domain.
      makeEngine("cert", { gated: true, bypassable: true, spy: () => (certRan = true) }),
    ];
    await evaluateUrl("https://example.com/", engines, undefined, undefined, popular);
    expect(certRan).toBe(false);
  });
});

describe("reinforced blocklist override (fin de l'in-silençable)", () => {
  const suspicion = (spy?: () => void) =>
    makeEngine("lookalike", { bypassable: true, signals: [strong], spy });
  const blocklist = (signals: Signal[], spy?: () => void) =>
    makeEngine("blocklist", { bypassable: false, signals, spy });

  it("overridden domain: even the blocklist (certainty) engine is skipped -> ok", async () => {
    let blocklistRan = false;
    const engines = [suspicion(), blocklist([strong], () => (blocklistRan = true))];
    const v = await evaluateUrl("https://example.com/", engines, undefined, overriding("example.com"));
    expect(v.level).toBe("ok");
    expect(blocklistRan).toBe(false); // the certainty engine never ran
  });

  it("ordinary trust (no override) still lets the blocklist fire -> block", async () => {
    // Same domain, plain allowlist: asymmetry preserved, the match stays visible.
    const engines = [suspicion(), blocklist([strong])];
    const v = await evaluateUrl("https://example.com/", engines, undefined, allowing("example.com"));
    expect(v.level).toBe("block");
    expect(v.userAllowlisted).toBe(true);
  });

  it("override with no allowlist method at all is a no-op (eval/tests path)", async () => {
    const engines = [blocklist([strong])];
    const v = await evaluateUrl("https://example.com/", engines, undefined, allowing());
    expect(v.level).toBe("block"); // allowing() has no hasBlocklistOverride -> undefined
  });
});
