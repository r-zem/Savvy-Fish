import type { BackgroundController, BrowserAdapter } from "./background.js";

// Minimal typing of the WebExtensions API slice the background entries touch,
// plus the wiring that is IDENTICAL on both platforms (adapter, messages, tab
// cleanup). Same approach as user-allowlist.ts: no @types/chrome /
// webextension-polyfill dependency — we describe only what we use, promise-
// flavoured (Chrome MV3 and Firefox both return promises for these calls).
//
// Only the NAVIGATION source differs per platform and stays in each entry:
//   - platform/chrome/background.ts  : webNavigation.onCommitted + tabs.update
//   - platform/firefox/background.ts : blocking webRequest.onHeadersReceived
// See platform/README.md for the full picture.

export interface TabLike {
  id?: number;
}
export interface MessageSenderLike {
  tab?: TabLike;
}
export interface EventLike<F> {
  addListener(cb: F, ...extra: unknown[]): void;
}

/** webNavigation.onCommitted details (the slice we read). */
export interface NavCommittedDetails {
  tabId: number;
  frameId: number;
  url: string;
}

/** webRequest.onHeadersReceived details (the slice we read). */
export interface HeadersReceivedDetails {
  requestId: string;
  tabId: number;
  url: string;
}
export interface BlockingResponse {
  redirectUrl?: string;
}

export interface WebExtApi {
  runtime: {
    getURL(path: string): string;
    onMessage: EventLike<
      (msg: unknown, sender: MessageSenderLike, sendResponse: (r: unknown) => void) => boolean | void
    >;
  };
  tabs: {
    update(tabId: number, props: { url: string }): Promise<unknown>;
    remove(tabId: number): Promise<unknown>;
    /** Absent on some versions — the adapter feature-detects and the controller
     *  falls back to closing the tab. */
    goBack?: (tabId: number) => Promise<unknown>;
    query(info: { active: boolean; currentWindow: boolean }): Promise<TabLike[]>;
    onRemoved: EventLike<(tabId: number) => void>;
  };
  action: {
    setBadgeText(d: { tabId: number; text: string }): unknown;
    setBadgeBackgroundColor(d: { tabId: number; color: string }): unknown;
    setTitle(d: { tabId: number; title: string }): unknown;
  };
  webNavigation?: {
    onCommitted: EventLike<(d: NavCommittedDetails) => void>;
  };
  webRequest?: {
    onHeadersReceived: {
      addListener(
        cb: (d: HeadersReceivedDetails) => Promise<BlockingResponse> | BlockingResponse,
        filter: { urls: string[]; types: string[] },
        extraInfoSpec: string[],
      ): void;
    };
    getSecurityInfo(requestId: string, options?: Record<string, unknown>): Promise<unknown>;
  };
}

/** The BrowserAdapter over a real WebExtensions API — same for both platforms. */
export function adapterFor(api: WebExtApi): BrowserAdapter {
  return {
    getURL: (p) => api.runtime.getURL(p),
    updateTab: async (tabId, url) => void (await api.tabs.update(tabId, { url })),
    goBack: async (tabId) => {
      if (!api.tabs.goBack) throw new Error("tabs.goBack unsupported");
      await api.tabs.goBack(tabId); // rejects when there is no history — wanted
    },
    removeTab: async (tabId) => void (await api.tabs.remove(tabId)),
    setBadge: (tabId, spec) => {
      api.action.setBadgeText({ tabId, text: spec.text });
      api.action.setBadgeBackgroundColor({ tabId, color: spec.color });
      api.action.setTitle({ tabId, title: spec.title });
    },
    clearBadge: (tabId) => {
      api.action.setBadgeText({ tabId, text: "" });
      api.action.setTitle({ tabId, title: "PhishGuard" });
    },
    activeTabId: async () => (await api.tabs.query({ active: true, currentWindow: true }))[0]?.id,
  };
}

/** `fetchJson` for load-deps over the packaged data/ files. */
export function packagedFetchJson(api: WebExtApi): (path: string) => Promise<unknown> {
  return async (path) => {
    const res = await fetch(api.runtime.getURL(path));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
}

/** `fetchBytes` for load-deps over the packaged binary artifacts (kanon.bin). */
export function packagedFetchBytes(api: WebExtApi): (path: string) => Promise<Uint8Array> {
  return async (path) => {
    const res = await fetch(api.runtime.getURL(path));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };
}

/**
 * Wires the platform-independent listeners. MV3 rule: listeners MUST be
 * registered synchronously at top level, so they receive a PROMISE of the
 * controller and await it inside (events arriving during init just wait).
 *
 * FAIL-OPEN: if init rejected (missing artifact, storage error), every handler
 * lands in the catch — navigation is never blocked and messages get `undefined`
 * (the UI pages all have a standalone fallback). Detection being down is loud
 * in the console but silent for browsing; that is the intended trade-off.
 */
export function wireCommonListeners(api: WebExtApi, ready: Promise<BackgroundController>): void {
  api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    ready
      .then((c) => c.onMessage(msg, sender.tab?.id))
      .then(sendResponse)
      .catch((err) => {
        console.error("[phishguard] message failed:", err);
        sendResponse(undefined);
      });
    return true; // async sendResponse — keep the channel open (both browsers)
  });

  api.tabs.onRemoved.addListener((tabId) => {
    ready.then((c) => c.onTabRemoved(tabId)).catch(() => {});
  });

  ready.catch((err) => console.error("[phishguard] init FAILED — detection is OFF:", err));
}
