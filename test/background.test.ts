import { describe, it, expect } from "vitest";
import {
  BackgroundController,
  type AllowlistApi,
  type BrowserAdapter,
} from "../platform/shared/background.js";
import type { Engine, NormalizedTarget, Signal } from "../core/types.js";

// Unit tests of the shared background controller against a fake browser
// adapter and stub engines (same pattern as orchestrate.test.ts). This is the
// executable version of the message/navigation contract in platform/README.md.

const EXT = "ext://phishguard/";

function makeEngine(
  name: string,
  opts: { bypassable?: boolean; signals?: Signal[] } = {},
): Engine {
  return {
    name,
    bypassableByAllowlist: opts.bypassable ?? true,
    mayLeakData: false,
    async analyze(_t: NormalizedTarget): Promise<Signal[]> {
      return opts.signals ?? [];
    },
  };
}

// severity × weight: 0.9025 -> block (≥ 0.75) ; 0.48 -> caution (≥ 0.4).
const blockSignal: Signal = { engine: "e", kind: "lookalike.typosquat", severity: 0.95, weight: 0.95, detail: "d" };
const cautionSignal: Signal = { engine: "e", kind: "lookalike.combosquat", severity: 0.6, weight: 0.8, detail: "d" };

interface FakeBrowser {
  adapter: BrowserAdapter;
  calls: string[];
  badges: Map<number, string>;
}

function makeBrowser(opts: { goBackFails?: boolean } = {}): FakeBrowser {
  const calls: string[] = [];
  const badges = new Map<number, string>();
  const adapter: BrowserAdapter = {
    getURL: (p) => EXT + p,
    updateTab: async (t, u) => void calls.push(`update:${t}:${u}`),
    goBack: async (t) => {
      if (opts.goBackFails) throw new Error("no history");
      calls.push(`goBack:${t}`);
    },
    removeTab: async (t) => void calls.push(`remove:${t}`),
    setBadge: (t, s) => {
      badges.set(t, s.text);
      calls.push(`badge:${t}:${s.text}`);
    },
    clearBadge: (t) => {
      badges.delete(t);
      calls.push(`clearBadge:${t}`);
    },
    activeTabId: async () => 7,
  };
  return { adapter, calls, badges };
}

function makeAllowlist(...domains: string[]): AllowlistApi {
  const set = new Set(domains);
  return {
    has: (d) => set.has(d),
    list: () => [...set].sort(),
    add: async (d) => void set.add(d),
    remove: async (d) => void set.delete(d),
  };
}

function controllerWith(engines: Engine[], browser = makeBrowser(), allowlist = makeAllowlist()) {
  return {
    controller: new BackgroundController({ engines, allowlist, adapter: browser.adapter }),
    browser,
    allowlist,
  };
}

const PHISH = "https://paypa1-login.top/verify";
const CLEAN = "https://example.com/";

describe("onNavigation — verdict, badge, redirect", () => {
  it("block -> returns the warning URL (params ride the query string)", async () => {
    const { controller, browser } = controllerWith([makeEngine("e", { signals: [blockSignal] })]);
    const redirect = await controller.onNavigation(1, PHISH);
    expect(redirect).not.toBeNull();
    expect(redirect!.startsWith(`${EXT}ui/warning.html?`)).toBe(true);
    const q = new URLSearchParams(redirect!.split("?")[1]);
    expect(q.get("url")).toBe(PHISH);
    expect(q.get("domain")).toBe("paypa1-login.top");
    expect(q.get("allowlisted")).toBe("0");
    expect(browser.badges.get(1)).toBe("✕");
  });

  it("caution -> no redirect, orange badge (banner reads it via get-state)", async () => {
    const { controller, browser } = controllerWith([makeEngine("e", { signals: [cautionSignal] })]);
    expect(await controller.onNavigation(1, PHISH)).toBeNull();
    expect(browser.badges.get(1)).toBe("!");
    const state = await controller.onMessage({ type: "phishguard:get-state" }, 1);
    expect(state).toMatchObject({ level: "caution", domain: "paypa1-login.top" });
    expect((state as { reason: string }).reason).not.toBe("");
  });

  it("ok -> no redirect, green badge", async () => {
    const { controller, browser } = controllerWith([makeEngine("e")]);
    expect(await controller.onNavigation(1, CLEAN)).toBeNull();
    expect(browser.badges.get(1)).toBe("✓");
  });

  it("popular registrable: suspicion engines are skipped (P3 fast path is wired)", async () => {
    const browser = makeBrowser();
    const controller = new BackgroundController({
      engines: [makeEngine("e", { signals: [blockSignal] })], // bypassable (default)
      allowlist: makeAllowlist(),
      adapter: browser.adapter,
      popularDomains: new Set(["paypa1-login.top"]),
    });
    // The would-be blocking suspicion signal never runs -> clean verdict.
    expect(await controller.onNavigation(1, PHISH)).toBeNull();
    expect(browser.badges.get(1)).toBe("✓");
  });

  it("non-web schemes are skipped and clear the tab's state", async () => {
    const { controller, browser } = controllerWith([makeEngine("e", { signals: [blockSignal] })]);
    await controller.onNavigation(1, PHISH);
    expect(await controller.onNavigation(1, "chrome://settings/")).toBeNull();
    expect(browser.badges.has(1)).toBe(false);
    const state = await controller.onMessage({ type: "phishguard:get-state" }, 1);
    expect(state).toMatchObject({ level: "ok", domain: "" });
  });

  it("our own warning page is skipped WITHOUT touching the cached verdict", async () => {
    const { controller, browser } = controllerWith([makeEngine("e", { signals: [blockSignal] })]);
    await controller.onNavigation(1, PHISH);
    expect(await controller.onNavigation(1, `${EXT}ui/warning.html?url=x`)).toBeNull();
    expect(browser.badges.get(1)).toBe("✕"); // badge intact
    const state = await controller.onMessage({ type: "phishguard:get-state" }, 1);
    expect(state).toMatchObject({ level: "block", domain: "paypa1-login.top" });
  });
});

describe("proceed — one-shot session bypass (no redirect loop)", () => {
  it("lets the exact URL through once with an honest red badge, then re-blocks", async () => {
    const { controller, browser } = controllerWith([makeEngine("e", { signals: [blockSignal] })]);
    await controller.onNavigation(1, PHISH);

    await controller.onMessage({ type: "phishguard:proceed", url: PHISH }, 1);
    expect(browser.calls).toContain(`update:1:${PHISH}`);

    expect(await controller.onNavigation(1, PHISH)).toBeNull(); // bypassed once
    expect(browser.badges.get(1)).toBe("✕"); // badge stays honest
    expect(await controller.onNavigation(1, PHISH)).not.toBeNull(); // one-shot only
  });

  it("the bypass is per-tab", async () => {
    const { controller } = controllerWith([makeEngine("e", { signals: [blockSignal] })]);
    await controller.onNavigation(1, PHISH);
    await controller.onMessage({ type: "phishguard:proceed", url: PHISH }, 1);
    expect(await controller.onNavigation(2, PHISH)).not.toBeNull(); // other tab still blocked
  });
});

describe("back — return to safety without looping (Chrome history quirk)", () => {
  it("goBack, then a re-commit of the blocked URL triggers a second goBack instead of a re-warn", async () => {
    const { controller, browser } = controllerWith([makeEngine("e", { signals: [blockSignal] })]);
    await controller.onNavigation(1, PHISH);

    await controller.onMessage({ type: "phishguard:back" }, 1);
    expect(browser.calls).toContain("goBack:1");

    // Chrome: history was [prev, phish, warning]; goBack re-commits phish.
    expect(await controller.onNavigation(1, PHISH)).toBeNull();
    expect(browser.calls.filter((c) => c === "goBack:1")).toHaveLength(2);

    // The suppression was one-shot: a fresh navigation to the URL blocks again.
    expect(await controller.onNavigation(1, PHISH)).not.toBeNull();
  });

  it("any other navigation voids the suppression", async () => {
    const { controller } = controllerWith([makeEngine("e", { signals: [blockSignal] })]);
    await controller.onNavigation(1, PHISH);
    await controller.onMessage({ type: "phishguard:back" }, 1);
    await controller.onNavigation(1, CLEAN); // lands elsewhere (Firefox path, or prev page)
    expect(await controller.onNavigation(1, PHISH)).not.toBeNull(); // no stale suppression
  });

  it("falls back to closing the tab when there is no history", async () => {
    const browser = makeBrowser({ goBackFails: true });
    const { controller } = controllerWith([makeEngine("e", { signals: [blockSignal] })], browser);
    await controller.onNavigation(1, PHISH);
    await controller.onMessage({ type: "phishguard:back" }, 1);
    expect(browser.calls).toContain("remove:1");
  });
});

describe("allowlist messages", () => {
  it("add {domain, url} trusts the domain then navigates the sender tab (warning-page flow)", async () => {
    const { controller, browser, allowlist } = controllerWith([
      makeEngine("e", { signals: [blockSignal], bypassable: true }),
    ]);
    await controller.onNavigation(1, PHISH);
    await controller.onMessage(
      { type: "phishguard:allowlist-add", domain: "paypa1-login.top", url: PHISH },
      1,
    );
    expect(allowlist.has("paypa1-login.top")).toBe(true);
    expect(browser.calls).toContain(`update:1:${PHISH}`);
    // Re-navigation: the suspicion engine is bypassed -> ok, no warning.
    expect(await controller.onNavigation(1, PHISH)).toBeNull();
    expect(browser.badges.get(1)).toBe("✓");
  });

  it("add {domain} without url (banner/popup flow) does not navigate", async () => {
    const { controller, browser, allowlist } = controllerWith([makeEngine("e")]);
    await controller.onMessage({ type: "phishguard:allowlist-add", domain: "example.com" }, 3);
    expect(allowlist.has("example.com")).toBe(true);
    expect(browser.calls.some((c) => c.startsWith("update:"))).toBe(false);
  });

  it("list and remove round-trip", async () => {
    const { controller } = controllerWith([makeEngine("e")], makeBrowser(), makeAllowlist("a.com", "b.com"));
    expect(await controller.onMessage({ type: "phishguard:allowlist-list" })).toEqual(["a.com", "b.com"]);
    await controller.onMessage({ type: "phishguard:allowlist-remove", domain: "a.com" });
    expect(await controller.onMessage({ type: "phishguard:allowlist-list" })).toEqual(["b.com"]);
  });

  it("a CERTAINTY engine still blocks an allowlisted domain, and the warning says so", async () => {
    const { controller } = controllerWith(
      [makeEngine("blocklist", { signals: [blockSignal], bypassable: false })],
      makeBrowser(),
      makeAllowlist("paypa1-login.top"),
    );
    const redirect = await controller.onNavigation(1, PHISH);
    expect(redirect).not.toBeNull();
    const q = new URLSearchParams(redirect!.split("?")[1]);
    expect(q.get("allowlisted")).toBe("1"); // ui/warning.js shows the blunt variant
  });
});

describe("get-state / lifecycle / robustness", () => {
  it("without a sender tab (popup), get-state falls back to the active tab", async () => {
    const { controller } = controllerWith([makeEngine("e", { signals: [cautionSignal] })]);
    await controller.onNavigation(7, PHISH); // 7 = fake activeTabId
    const state = await controller.onMessage({ type: "phishguard:get-state" });
    expect(state).toMatchObject({ level: "caution", domain: "paypa1-login.top" });
  });

  it("reports allowlisted=true for a trusted domain", async () => {
    const { controller } = controllerWith(
      [makeEngine("e")],
      makeBrowser(),
      makeAllowlist("example.com"),
    );
    await controller.onNavigation(1, CLEAN);
    const state = await controller.onMessage({ type: "phishguard:get-state" }, 1);
    expect(state).toMatchObject({ level: "ok", domain: "example.com", allowlisted: true });
  });

  it("onTabRemoved forgets the tab entirely", async () => {
    const { controller } = controllerWith([makeEngine("e", { signals: [blockSignal] })]);
    await controller.onNavigation(1, PHISH);
    await controller.onMessage({ type: "phishguard:proceed", url: PHISH }, 1);
    controller.onTabRemoved(1);
    const state = await controller.onMessage({ type: "phishguard:get-state" }, 1);
    expect(state).toMatchObject({ level: "ok", domain: "" });
    expect(await controller.onNavigation(1, PHISH)).not.toBeNull(); // bypass gone too
  });

  it("ignores unknown or malformed messages", async () => {
    const { controller } = controllerWith([makeEngine("e")]);
    expect(await controller.onMessage({ type: "phishguard:nope" }, 1)).toBeUndefined();
    expect(await controller.onMessage("junk", 1)).toBeUndefined();
    expect(await controller.onMessage(null, 1)).toBeUndefined();
    expect(await controller.onMessage({ type: "phishguard:proceed" }, 1)).toBeUndefined();
  });
});
