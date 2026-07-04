# platform/firefox

The more capable build. Imports the same `core/`.
**The shared wiring — controller, message contract, state ownership, build,
"how to add a feature" — is documented in [`../README.md`](../README.md). Read
that first.** This file only covers what is Firefox-specific.

- **Entry**: `background.ts` — an event page, bundled by `tools/build-ext.ts`
  into `dist/firefox/background.js`. Thin by design: init + adapters + one listener.
- **Navigation hook = blocking `webRequest.onHeadersReceived`** (main frame): a
  `block` verdict returns `{ redirectUrl }`, so the phishing page **never loads
  and never enters tab history** — no flash (unlike Chrome), and the controller's
  back-suppression simply never fires here.
- **Certificate**: `local-cert-source.ts`. `getSecurityInfo(requestId)` is called
  **inside the same blocking listener** and reads the live certificate of the
  connection the browser already made — no extra network request, no leak (this
  is why the Firefox privacy budget is 0 even on phishing). The facts are cached
  (hostname → `SecurityInfo`) *before* `evaluateUrl` runs, so the gated cert
  engine sees them for this very navigation. Task 1 (richer deterministic cert
  rules) plugs into `securityInfoToFacts` / `core/cert/score-cert.ts`.
- **ML / blocklist**: same as Chrome — pure-TS `CnnModel`, local k-anonymity
  (`../README.md`, "Packaged data").
- **Permissions**: `webRequest` + `webRequestBlocking` + host permissions.
  ⚠️ Firefox MV3 treats host permissions as **opt-in**: if navigation is not
  intercepted (nothing blocks, no badge), grant them in about:addons →
  PhishGuard → Permissions.
