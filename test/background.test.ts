import { describe, it, expect } from "vitest";
import {
  BackgroundController,
  type AllowlistApi,
  type BrowserAdapter,
  type PauseApi,
} from "../platform/shared/background.js";
import { PAUSE_DURATION_MS } from "../platform/shared/pause.js";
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
// A real blocklist (certainty) match — drives the interstitial's reinforced path.
const blocklistSignal: Signal = { engine: "blocklist", kind: "blocklist.feed_match", severity: 0.95, weight: 0.95, detail: "d" };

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
  const trust = new Set(domains);
  const override = new Set<string>();
  return {
    has: (d) => trust.has(d) || override.has(d),
    hasBlocklistOverride: (d) => override.has(d),
    list: () => [...new Set([...trust, ...override])].sort(),
    add: async (d) => void trust.add(d),
    addOverride: async (d) => void override.add(d),
    remove: async (d) => void (trust.delete(d), override.delete(d)),
    exportData: () => ({ trusted: [...trust].sort(), overrides: [...override].sort() }),
    importData: async (data) => {
      const fresh = [...new Set([...data.trusted, ...data.overrides])].filter(
        (d) => !trust.has(d) && !override.has(d),
      );
      for (const d of data.trusted) trust.add(d);
      for (const d of data.overrides) override.add(d);
      return fresh.length;
    },
    clear: async () => {
      trust.clear();
      override.clear();
    },
  };
}

// In-memory PauseApi (the real PauseState is covered by test/pause.test.ts).
function makePause(until = 0): PauseApi {
  const state = { until };
  return {
    pausedUntil: () => (state.until > Date.now() ? state.until : 0),
    pause: async () => (state.until = Date.now() + PAUSE_DURATION_MS),
    resume: async () => void (state.until = 0),
  };
}

function controllerWith(
  engines: Engine[],
  browser = makeBrowser(),
  allowlist = makeAllowlist(),
  pause?: PauseApi,
) {
  return {
    controller: new BackgroundController({ engines, allowlist, adapter: browser.adapter, pause }),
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

// Pre-store hardening: the controller navigates ONLY to the web. A message
// carrying a `javascript:` / `data:` URL must never reach tabs.update(), where
// it would run with the target page's authority.
describe("navigation guard — only http(s) URLs may reach tabs.update", () => {
  const HOSTILE = ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "file:///etc/passwd", "not a url"];

  it.each(HOSTILE)("proceed rejects %s (no navigation, no bypass)", async (url) => {
    const { controller, browser } = controllerWith([makeEngine("e", { signals: [blockSignal] })]);
    await controller.onNavigation(1, PHISH);

    expect(await controller.onMessage({ type: "phishguard:proceed", url }, 1)).toBeUndefined();
    expect(browser.calls.some((c) => c.startsWith("update:"))).toBe(false);
    // and the one-shot bypass was NOT armed: the real URL still blocks
    expect(await controller.onNavigation(1, PHISH)).not.toBeNull();
  });

  it.each(HOSTILE)("allowlist-add trusts the domain but refuses to navigate to %s", async (url) => {
    const { controller, browser, allowlist } = controllerWith([makeEngine("e", { signals: [blockSignal] })]);

    expect(await controller.onMessage({ type: "phishguard:allowlist-add", domain: "example.com", url }, 1)).toBe(true);
    expect(allowlist.has("example.com")).toBe(true); // the trust decision still stands
    expect(browser.calls.some((c) => c.startsWith("update:"))).toBe(false);
  });

  it.each(HOSTILE)("allowlist-override-add likewise refuses to navigate to %s", async (url) => {
    const { controller, browser, allowlist } = controllerWith([makeEngine("e", { signals: [blocklistSignal] })]);

    expect(
      await controller.onMessage({ type: "phishguard:allowlist-override-add", domain: "example.com", url }, 1),
    ).toBe(true);
    expect(allowlist.hasBlocklistOverride("example.com")).toBe(true);
    expect(browser.calls.some((c) => c.startsWith("update:"))).toBe(false);
  });

  it("http and https still go through untouched", async () => {
    const { controller, browser } = controllerWith([makeEngine("e", { signals: [blockSignal] })]);
    await controller.onMessage({ type: "phishguard:proceed", url: PHISH }, 1);
    await controller.onMessage({ type: "phishguard:proceed", url: "http://plain.example/x" }, 2);
    expect(browser.calls).toContain(`update:1:${PHISH}`);
    expect(browser.calls).toContain("update:2:http://plain.example/x");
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
      [makeEngine("blocklist", { signals: [blocklistSignal], bypassable: false })],
      makeBrowser(),
      makeAllowlist("paypa1-login.top"),
    );
    const redirect = await controller.onNavigation(1, PHISH);
    expect(redirect).not.toBeNull();
    const q = new URLSearchParams(redirect!.split("?")[1]);
    expect(q.get("allowlisted")).toBe("1"); // ui/warning.js shows the blunt variant
    expect(q.get("blocklisted")).toBe("1"); // ...and reveals the reinforced override
  });

  it("blocklisted=1 only when a blocklist match caused the block (suspicion -> 0)", async () => {
    const { controller } = controllerWith([makeEngine("e", { signals: [blockSignal] })]);
    const redirect = await controller.onNavigation(1, PHISH);
    const q = new URLSearchParams(redirect!.split("?")[1]);
    expect(q.get("blocklisted")).toBe("0"); // pure suspicion block -> ordinary trust button
  });

  it("override-add force-trusts past a blocklist match; re-navigation then passes", async () => {
    const { controller, browser, allowlist } = controllerWith([
      makeEngine("blocklist", { signals: [blocklistSignal], bypassable: false }),
    ]);
    await controller.onNavigation(1, PHISH); // blocks
    await controller.onMessage(
      { type: "phishguard:allowlist-override-add", domain: "paypa1-login.top", url: PHISH },
      1,
    );
    expect(allowlist.hasBlocklistOverride("paypa1-login.top")).toBe(true);
    expect(browser.calls).toContain(`update:1:${PHISH}`);
    // Re-navigation: the certainty engine is now silenced -> ok, no warning.
    expect(await controller.onNavigation(1, PHISH)).toBeNull();
    expect(browser.badges.get(1)).toBe("✓");
  });

  it("ordinary trust does NOT silence the blocklist (asymmetry preserved)", async () => {
    const { controller, allowlist } = controllerWith([
      makeEngine("blocklist", { signals: [blocklistSignal], bypassable: false }),
    ]);
    await controller.onNavigation(1, PHISH);
    await controller.onMessage(
      { type: "phishguard:allowlist-add", domain: "paypa1-login.top", url: PHISH },
      1,
    );
    expect(allowlist.has("paypa1-login.top")).toBe(true);
    expect(allowlist.hasBlocklistOverride("paypa1-login.top")).toBe(false);
    // Still blocks on re-navigation: ordinary trust never exempts the blocklist.
    expect(await controller.onNavigation(1, PHISH)).not.toBeNull();
  });
});

describe("allowlist tools — export / import / clear (popup list tools)", () => {
  it("export wraps both tiers in a self-describing envelope", async () => {
    const allowlist = makeAllowlist("b.com", "a.com");
    await allowlist.addOverride("forced.com");
    const { controller } = controllerWith([makeEngine("e")], makeBrowser(), allowlist);
    const doc = await controller.onMessage({ type: "phishguard:allowlist-export" });
    expect(doc).toMatchObject({
      format: "phishguard-allowlist",
      version: 1,
      trusted: ["a.com", "b.com"],
      overrides: ["forced.com"],
    });
    expect(typeof (doc as { exportedAt: string }).exportedAt).toBe("string");
  });

  it("import merges a valid file (tiers preserved, entries lowercased) and counts the new ones", async () => {
    const { controller, allowlist } = controllerWith(
      [makeEngine("e")],
      makeBrowser(),
      makeAllowlist("a.com"),
    );
    const res = await controller.onMessage({
      type: "phishguard:allowlist-import",
      data: {
        format: "phishguard-allowlist",
        version: 1,
        trusted: ["a.com", "B.com"],
        overrides: ["forced.com"],
      },
    });
    expect(res).toEqual({ added: 2 }); // a.com was already trusted
    expect(allowlist.has("a.com")).toBe(true); // never removes
    expect(allowlist.has("b.com")).toBe(true);
    expect(allowlist.hasBlocklistOverride("forced.com")).toBe(true); // tier survives the trip
  });

  it("import rejects anything that is not an allowlist export (undefined -> the popup says invalid)", async () => {
    const { controller, allowlist } = controllerWith([makeEngine("e")]);
    for (const bad of [null, 42, "x", [], {}, { name: "package.json" }, { trusted: "a.com" }]) {
      expect(
        await controller.onMessage({ type: "phishguard:allowlist-import", data: bad }),
      ).toBeUndefined();
    }
    expect(allowlist.list()).toEqual([]); // nothing slipped in
  });

  it("clear empties the list (both tiers)", async () => {
    const allowlist = makeAllowlist("a.com");
    await allowlist.addOverride("forced.com");
    const { controller } = controllerWith([makeEngine("e")], makeBrowser(), allowlist);
    expect(await controller.onMessage({ type: "phishguard:allowlist-clear" })).toBe(true);
    expect(await controller.onMessage({ type: "phishguard:allowlist-list" })).toEqual([]);
    expect(allowlist.hasBlocklistOverride("forced.com")).toBe(false);
  });
});

describe("check-url — the popup's check-an-address bar", () => {
  it("evaluates a typed URL through the navigation pipeline, with ZERO side effects", async () => {
    const { controller, browser } = controllerWith([makeEngine("e", { signals: [blockSignal] })]);
    const res = await controller.onMessage({ type: "phishguard:check-url", url: PHISH });
    expect(res).toMatchObject({ level: "block", domain: "paypa1-login.top", detail: "d", engine: "e" });
    expect((res as { reason: string }).reason).not.toBe("");
    // No badge, no navigation, no cached verdict (the active tab still reads ok).
    expect(browser.calls).toHaveLength(0);
    const state = await controller.onMessage({ type: "phishguard:get-state" });
    expect(state).toMatchObject({ level: "ok", domain: "" });
  });

  it("prepends https:// to a schemeless input", async () => {
    const { controller } = controllerWith([makeEngine("e", { signals: [blockSignal] })]);
    const res = await controller.onMessage({ type: "phishguard:check-url", url: " paypa1-login.top/verify " });
    expect(res).toMatchObject({ level: "block", domain: "paypa1-login.top" });
  });

  it("clean URL -> ok with an empty reason", async () => {
    const { controller } = controllerWith([makeEngine("e")]);
    const res = await controller.onMessage({ type: "phishguard:check-url", url: CLEAN });
    expect(res).toMatchObject({ level: "ok", domain: "example.com", reason: "" });
  });

  it("unevaluable input -> {level:'invalid'} (never undefined: the popup must tell it apart from a dead background)", async () => {
    const { controller } = controllerWith([makeEngine("e")]);
    for (const bad of ["", "   ", "ftp://example.com/x", "not a url", "localhost"]) {
      expect(await controller.onMessage({ type: "phishguard:check-url", url: bad })).toEqual({ level: "invalid" });
    }
    // Malformed message (no url) stays undefined per the contract.
    expect(await controller.onMessage({ type: "phishguard:check-url" })).toBeUndefined();
  });

  it("honours the allowlist asymmetry: suspicion silenced, blocklist still hits", async () => {
    const allowlist = makeAllowlist("paypa1-login.top");
    const suspicion = controllerWith([makeEngine("e", { signals: [blockSignal] })], makeBrowser(), allowlist);
    expect(
      await suspicion.controller.onMessage({ type: "phishguard:check-url", url: PHISH }),
    ).toMatchObject({ level: "ok" });

    const certainty = controllerWith(
      [makeEngine("blocklist", { signals: [blocklistSignal], bypassable: false })],
      makeBrowser(),
      makeAllowlist("paypa1-login.top"),
    );
    expect(
      await certainty.controller.onMessage({ type: "phishguard:check-url", url: PHISH }),
    ).toMatchObject({ level: "block" });
  });
});

describe("pause temporaire — tout suspendu 24 h, reprise auto", () => {
  it("phishguard:pause suspend TOUT (blocklist comprise), badge nettoyé ; pause-clear reprend", async () => {
    const { controller, browser } = controllerWith(
      [makeEngine("blocklist", { signals: [blocklistSignal], bypassable: false })],
      makeBrowser(),
      makeAllowlist(),
      makePause(),
    );
    await controller.onNavigation(1, PHISH); // bloque avant la pause
    expect(browser.badges.get(1)).toBe("✕");

    const res = await controller.onMessage({ type: "phishguard:pause" });
    expect(res).toMatchObject({ durationMs: PAUSE_DURATION_MS });
    const until = (res as { until: number }).until;
    expect(until).toBeGreaterThan(Date.now());
    expect(until).toBeLessThanOrEqual(Date.now() + PAUSE_DURATION_MS);

    // En pause : même le moteur de CERTITUDE ne tourne pas — la pause remplace
    // la désinstallation, pas l'allowlist (aucune asymétrie ici).
    expect(await controller.onNavigation(1, PHISH)).toBeNull();
    expect(browser.badges.has(1)).toBe(false); // « rien vérifié », pas « rien trouvé »
    const state = await controller.onMessage({ type: "phishguard:get-state" }, 1);
    expect(state).toMatchObject({ level: "ok" });

    expect(await controller.onMessage({ type: "phishguard:pause-clear" })).toBe(true);
    expect(await controller.onNavigation(1, PHISH)).not.toBeNull(); // protection de retour
  });

  it("échéance passée = reprise automatique, sans message ni timer", async () => {
    const { controller } = controllerWith(
      [makeEngine("e", { signals: [blockSignal] })],
      makeBrowser(),
      makeAllowlist(),
      makePause(Date.now() - 1), // pause expirée
    );
    expect(await controller.onNavigation(1, PHISH)).not.toBeNull();
  });

  it("check-url reste actif pendant la pause (démarche explicite de l'utilisateur)", async () => {
    const pause = makePause();
    const { controller } = controllerWith(
      [makeEngine("e", { signals: [blockSignal] })],
      makeBrowser(),
      makeAllowlist(),
      pause,
    );
    await controller.onMessage({ type: "phishguard:pause" });
    expect(
      await controller.onMessage({ type: "phishguard:check-url", url: PHISH }),
    ).toMatchObject({ level: "block" });
  });

  it("pause-state rapporte l'échéance et la durée ; sans PauseApi les messages répondent undefined", async () => {
    const paused = controllerWith([makeEngine("e")], makeBrowser(), makeAllowlist(), makePause());
    expect(await paused.controller.onMessage({ type: "phishguard:pause-state" })).toEqual({
      until: 0,
      durationMs: PAUSE_DURATION_MS,
    });
    await paused.controller.onMessage({ type: "phishguard:pause" });
    const state = await paused.controller.onMessage({ type: "phishguard:pause-state" });
    expect((state as { until: number }).until).toBeGreaterThan(Date.now());

    const without = controllerWith([makeEngine("e")]); // pas de PauseApi (éval, vieux tests)
    for (const type of ["phishguard:pause", "phishguard:pause-clear", "phishguard:pause-state"]) {
      expect(await without.controller.onMessage({ type })).toBeUndefined();
    }
  });
});

describe("dom-facts — sondage DOM corroboratif (suggestion #1)", () => {
  // 0.36 = franchit la porte privacy (0.35) sans atteindre caution (0.4).
  const gateSignal: Signal = { engine: "e", kind: "lure.redirect", severity: 0.45, weight: 0.8, detail: "d" };
  // Faits DOM comme ui/banner.js les collecte sur la page PHISH.
  const formFacts = { title: "", passwordFormActions: ["https://evil-collect.top/gate.php"] };
  const titleFacts = { title: "Connexion PayPal", passwordFormActions: [] };

  it("caution + formulaire étranger → promotion en block : badge rouge et interstitiel", async () => {
    const { controller, browser } = controllerWith([makeEngine("e", { signals: [cautionSignal] })]);
    await controller.onNavigation(1, PHISH);
    // La bannière apprend par get-state que le background veut les faits DOM.
    const state = await controller.onMessage({ type: "phishguard:get-state" }, 1);
    expect(state).toMatchObject({ level: "caution", wantDomFacts: true });

    const fresh = await controller.onMessage(
      { type: "phishguard:dom-facts", url: PHISH, facts: formFacts },
      1,
    );
    expect(fresh).toMatchObject({ level: "block" }); // 0.48 ⊕ 0.56 = 0.771
    expect(browser.badges.get(1)).toBe("✕");
    expect(browser.calls.some((c) => c.startsWith(`update:1:${EXT}ui/warning.html?`))).toBe(true);
    // Corroboré et bloqué : plus jamais re-sondé.
    expect((fresh as { wantDomFacts?: boolean }).wantDomFacts).toBeUndefined();
  });

  it("porte franchie sans caution : le titre-marque promeut ok → caution (bannière), sans redirect", async () => {
    const { controller, browser } = controllerWith([makeEngine("e", { signals: [gateSignal] })]);
    await controller.onNavigation(1, PHISH);
    expect(browser.badges.get(1)).toBe("✓"); // 0.36 : sous caution, mais sondable
    const state = await controller.onMessage({ type: "phishguard:get-state" }, 1);
    expect(state).toMatchObject({ level: "ok", wantDomFacts: true });

    const fresh = await controller.onMessage(
      { type: "phishguard:dom-facts", url: PHISH, facts: titleFacts },
      1,
    );
    expect(fresh).toMatchObject({ level: "caution" }); // 0.36 ⊕ 0.40 = 0.616
    expect(browser.badges.get(1)).toBe("!");
    expect(browser.calls.some((c) => c.startsWith("update:"))).toBe(false);
  });

  it("page saine : jamais sondée, et des faits non sollicités sont ignorés", async () => {
    const { controller, browser } = controllerWith([makeEngine("e")]);
    await controller.onNavigation(1, CLEAN);
    const state = await controller.onMessage({ type: "phishguard:get-state" }, 1);
    expect((state as { wantDomFacts?: boolean }).wantDomFacts).toBeUndefined();

    const fresh = await controller.onMessage(
      { type: "phishguard:dom-facts", url: CLEAN, facts: formFacts },
      1,
    );
    expect(fresh).toMatchObject({ level: "ok" });
    expect(browser.badges.get(1)).toBe("✓");
  });

  it("idempotent : un doublon du message ne regonfle pas le noisy-OR", async () => {
    const { controller, browser } = controllerWith([makeEngine("e", { signals: [cautionSignal] })]);
    await controller.onNavigation(1, PHISH);
    const first = await controller.onMessage(
      { type: "phishguard:dom-facts", url: PHISH, facts: titleFacts },
      1,
    );
    expect(first).toMatchObject({ level: "caution" }); // 0.48 ⊕ 0.40 = 0.688
    expect((first as { wantDomFacts?: boolean }).wantDomFacts).toBeUndefined(); // déjà corroboré

    const second = await controller.onMessage(
      { type: "phishguard:dom-facts", url: PHISH, facts: titleFacts },
      1,
    );
    expect(second).toMatchObject({ level: "caution" }); // regonflé, ce serait 0.813 = block
    expect(browser.calls.some((c) => c.startsWith("update:"))).toBe(false);
  });

  it("message périmé (le tab a navigué depuis) ou malformé : ignoré", async () => {
    const { controller, browser } = controllerWith([makeEngine("e", { signals: [cautionSignal] })]);
    await controller.onNavigation(1, PHISH);
    for (const msg of [
      { type: "phishguard:dom-facts", url: CLEAN, facts: formFacts }, // autre URL
      { type: "phishguard:dom-facts", url: PHISH, facts: 42 },
      { type: "phishguard:dom-facts", url: PHISH, facts: {} },
      { type: "phishguard:dom-facts", facts: formFacts }, // pas d'url
    ]) {
      expect(await controller.onMessage(msg, 1)).toMatchObject({ level: "caution" });
    }
    expect(browser.calls.some((c) => c.startsWith("update:"))).toBe(false);
    // Sans tab émetteur (popup) : pas un flux légitime → undefined.
    expect(
      await controller.onMessage({ type: "phishguard:dom-facts", url: PHISH, facts: formFacts }),
    ).toBeUndefined();
  });

  it("domaine approuvé entre le verdict et les faits : corroboration refusée", async () => {
    const { controller, browser, allowlist } = controllerWith([
      makeEngine("e", { signals: [cautionSignal] }),
    ]);
    await controller.onNavigation(1, PHISH);
    await allowlist.add("paypa1-login.top");
    const fresh = await controller.onMessage(
      { type: "phishguard:dom-facts", url: PHISH, facts: formFacts },
      1,
    );
    expect(fresh).toMatchObject({ level: "caution", allowlisted: true }); // pas de block
    expect(browser.calls.some((c) => c.startsWith("update:"))).toBe(false);
  });

  it("en pause : les faits n'escaladent rien (la pause remplace la désinstallation)", async () => {
    const { controller, browser } = controllerWith(
      [makeEngine("e", { signals: [cautionSignal] })],
      makeBrowser(),
      makeAllowlist(),
      makePause(),
    );
    await controller.onNavigation(1, PHISH); // verdict caution mis en cache AVANT la pause
    await controller.onMessage({ type: "phishguard:pause" });
    const fresh = await controller.onMessage(
      { type: "phishguard:dom-facts", url: PHISH, facts: formFacts },
      1,
    );
    expect(fresh).toMatchObject({ level: "caution" }); // état rendu, rien d'escaladé
    expect(browser.calls.some((c) => c.startsWith(`update:1:${EXT}ui/warning.html`))).toBe(false);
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

  it("setSeverity forwards to the engines that opt in, skips the others", async () => {
    const seen: string[] = [];
    const optIn = makeEngine("ml");
    optIn.setSeverity = (s) => void seen.push(s);
    const { controller } = controllerWith([optIn, makeEngine("blocklist", { bypassable: false })]);
    controller.setSeverity("high");
    controller.setSeverity("low");
    expect(seen).toEqual(["high", "low"]); // and the engine without the hook did not throw
  });
});
