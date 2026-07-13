import { buildEngines } from "../../core/engines/index.js";
import { BackgroundController } from "../shared/background.js";
import { loadEngineDeps } from "../shared/load-deps.js";
import { PauseState } from "../shared/pause.js";
import { initSeverity } from "../shared/severity.js";
import { UserAllowlist } from "../shared/user-allowlist.js";
import { adapterFor, packagedFetchBytes, packagedFetchJson, wireCommonListeners, type WebExtApi } from "../shared/webext.js";

// Chrome MV3 service-worker ENTRY — bundled by tools/build-ext.ts into
// dist/chrome/background.js. Thin by design: everything testable lives in
// platform/shared/{background,webext,load-deps}.ts. See platform/README.md.
//
// Navigation source: webNavigation.onCommitted (main frame). MV3 cannot block
// a request before it loads (no blocking webRequest), so a `block` verdict
// REDIRECTS the already-committed tab to the warning page — the phishing page
// may flash briefly. This is Chrome's ceiling; Firefox does better (see its
// entry). Consequence handled in the controller: the blocked page stays in tab
// history, hence the back-suppression logic.
//
// The worker can be killed anytime: listeners are registered synchronously at
// top level (MV3 rule) and await the init promise inside. In-memory state loss
// is safe by design (see background.ts).

const chromeApi = (globalThis as unknown as { chrome: WebExtApi }).chrome;

const ready: Promise<BackgroundController> = (async () => {
  const [allowlist, pause, deps] = await Promise.all([
    UserAllowlist.load(),
    PauseState.load(),
    loadEngineDeps(packagedFetchJson(chromeApi), packagedFetchBytes(chromeApi)),
  ]);
  // No certSource on Chrome: reading the cert would need a CT-log query — an
  // external request, excluded by the privacy decision (CLAUDE.md). The cert
  // engine gets NullCertSource from buildEngines and stays silent.
  const controller = new BackgroundController({
    engines: buildEngines("chrome", deps),
    allowlist,
    pause,
    adapter: adapterFor(chromeApi),
    popularDomains: deps.popularDomains,
  });
  // Severity setting (popup): applied before the controller is ready, then
  // re-applied on every storage change.
  await initSeverity((s) => controller.setSeverity(s));
  return controller;
})();

wireCommonListeners(chromeApi, ready);

chromeApi.webNavigation!.onCommitted.addListener((details) => {
  if (details.frameId !== 0) return; // main frame only
  ready
    .then(async (controller) => {
      const warningUrl = await controller.onNavigation(details.tabId, details.url);
      if (warningUrl) await chromeApi.tabs.update(details.tabId, { url: warningUrl });
    })
    .catch((err) => console.error("[phishguard] navigation check failed:", err)); // fail-open
});
