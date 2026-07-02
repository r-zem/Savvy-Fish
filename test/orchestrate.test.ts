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

/** Allowlist stub: the given registrable domains are vouched for. */
function allowing(...domains: string[]): Allowlist {
  const set = new Set(domains);
  return { has: (d) => set.has(d) };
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
