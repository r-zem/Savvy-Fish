import { buildEngines } from "../../core/engines/index.js";
import { BackgroundController } from "../shared/background.js";
import { loadEngineDeps } from "../shared/load-deps.js";
import { PauseState } from "../shared/pause.js";
import { initSeverity } from "../shared/severity.js";
import { UserAllowlist } from "../shared/user-allowlist.js";
import { adapterFor, packagedFetchBytes, packagedFetchJson, wireCommonListeners, type WebExtApi } from "../shared/webext.js";
import { LocalCertSource, type SecurityInfo } from "./local-cert-source.js";

// Firefox event-page ENTRY — bundled by tools/build-ext.ts into
// dist/firefox/background.js. Thin by design: everything testable lives in
// platform/shared/{background,webext,load-deps}.ts. See platform/README.md.
//
// Navigation source: BLOCKING webRequest.onHeadersReceived (main frame). This
// is Firefox's double advantage over Chrome:
//   1. A `block` verdict returns { redirectUrl } — the phishing page NEVER
//      loads (no flash, nothing enters tab history, so the controller's
//      back-suppression simply never fires here).
//   2. getSecurityInfo() reads the LIVE certificate of the very connection the
//      browser already opened — zero extra network request, zero leak — and
//      feeds the cache BEFORE evaluateUrl runs, so the (gated) cert engine sees
//      the facts for THIS navigation.

const browserApi = (globalThis as unknown as { browser: WebExtApi }).browser;

/** hostname -> SecurityInfo, read by LocalCertSource during evaluation. Bounded
 *  crudely: certs are only corroborative, losing the cache is harmless. */
const certCache = new Map<string, SecurityInfo>();
const CERT_CACHE_MAX = 1000;

const ready: Promise<BackgroundController> = (async () => {
  const [allowlist, pause, deps] = await Promise.all([
    UserAllowlist.load(),
    PauseState.load(),
    loadEngineDeps(packagedFetchJson(browserApi), packagedFetchBytes(browserApi)),
  ]);
  deps.certSource = new LocalCertSource(certCache);
  const controller = new BackgroundController({
    engines: buildEngines("firefox", deps),
    allowlist,
    pause,
    adapter: adapterFor(browserApi),
    popularDomains: deps.popularDomains,
  });
  // Severity setting (popup): applied before the controller is ready, then
  // re-applied on every storage change.
  await initSeverity((s) => controller.setSeverity(s));
  return controller;
})();

wireCommonListeners(browserApi, ready);

browserApi.webRequest!.onHeadersReceived.addListener(
  async (details) => {
    if (details.tabId < 0) return {}; // not a tab (background fetch, etc.)
    try {
      const controller = await ready;

      // Cache the connection's cert facts first, so the cert engine can read
      // them for this very navigation. getSecurityInfo is only callable inside
      // a blocking onHeadersReceived listener — this is THE reason the
      // navigation hook is onHeadersReceived and not onBeforeRequest.
      try {
        const info = (await browserApi.webRequest!.getSecurityInfo(details.requestId, {})) as SecurityInfo;
        if (info) {
          if (certCache.size >= CERT_CACHE_MAX) certCache.clear();
          certCache.set(new URL(details.url).hostname, info);
        }
      } catch {
        // No security info (plain HTTP on some versions, etc.) — cert engine
        // just sees a cache miss. Never let this break the navigation check.
      }

      const warningUrl = await controller.onNavigation(details.tabId, details.url);
      if (warningUrl) return { redirectUrl: warningUrl };
    } catch (err) {
      console.error("[phishguard] navigation check failed:", err); // fail-open
    }
    return {};
  },
  { urls: ["http://*/*", "https://*/*"], types: ["main_frame"] },
  ["blocking"],
);
