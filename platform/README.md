# platform — wiring `core/` to the browsers

**Read this file before adding any feature that touches the extension.** It is the
single source of truth for how the engine, the background and the UI talk to each
other. `core/` decides (verdicts), `platform/` wires (events, storage, tabs),
`ui/` renders (dumb pages). If you find yourself putting logic in an entry file
or in `ui/*.js`, stop — it belongs in a testable `platform/shared/*` module.

## The flow

```
            NAVIGATION (main frame only)
Chrome   : webNavigation.onCommitted ──────────────┐   page already committed
Firefox  : webRequest.onHeadersReceived (blocking) ─┤   page NOT loaded yet
                                                    ▼
                    BackgroundController.onNavigation(tabId, url)
                      │  skip: extension pages / non-http(s)
                      │  one-shot checks: back-suppression, proceed-bypass
                      ▼
                    evaluateUrl(url, engines, cfg, allowlist, popularDomains)   ← core/orchestrate.ts
                      │  (registrable populaire ou allowlisté → moteurs de
                      │   suspicion sautés ; blocklist/kanon tournent toujours)
                      ▼
                    Verdict ──► badge (surface.ts)  +  per-tab cache
                      │
                      └─ block? ──► warning URL (warning.ts, verdict in query string)
                                     Chrome  : tabs.update(tabId, warningUrl)
                                     Firefox : return { redirectUrl }

            MESSAGES (ui/*.js → runtime.sendMessage)
warning.js / banner.js / popup.js ──► BackgroundController.onMessage(msg, senderTabId)
                                          └─► response (popup/banner render it)
```

The ONLY per-platform difference in the whole flow is the navigation hook and who
performs the redirect. Everything else is shared and unit-tested.

## Module map

| File | Role | Tested by |
|------|------|-----------|
| `shared/background.ts` | **The controller.** Per-tab verdict cache, one-shot proceed bypass, one-shot back-suppression, badge, all message handling. Owns the message contract types (`PhishguardMessage`, `TabState`). | `test/background.test.ts` |
| `shared/load-deps.ts` | Packaged `data/` artifacts → `EngineDeps` (CNN, kanon, popular domains). Owns `DATA_PATHS`. | `test/load-deps.test.ts` |
| `shared/webext.ts` | Minimal WebExtensions typing + `BrowserAdapter` impl + the listeners identical on both platforms (messages, tab cleanup). Dumb glue — keep it logic-free. | — (glue) |
| `shared/warning.ts` | `Verdict` → interstitial params / warning URL. | `test/warning.test.ts` |
| `shared/surface.ts` | `Verdict` → badge spec / human reason. | `test/surface.test.ts` |
| `shared/user-allowlist.ts` | Durable allowlist: `storage.local` + sync in-memory mirror. | `test/user-allowlist.test.ts` |
| `chrome/background.ts` | Entry: init + `onCommitted` → controller → `tabs.update`. | — (thin) |
| `firefox/background.ts` | Entry: init + blocking `onHeadersReceived` → cert cache → controller → `redirectUrl`. | — (thin) |
| `firefox/local-cert-source.ts` | `getSecurityInfo` → `CertFacts` (pure part tested). | `test/cert.test.ts` |
| `tools/build-ext.ts` | Assembles `dist/<browser>/`: manifest + esbuild bundle + `ui/` + `icons/` + `data/`. | build fails loudly |

## Message contract

The normative definition is the `PhishguardMessage` / `TabState` types in
`shared/background.ts`; `test/background.test.ts` is the executable version.
Senders are the three dumb pages (`ui/warning.js`, `ui/banner.js`, `ui/popup.js`).

| `type` | Payload | Sender | Response | Effect |
|--------|---------|--------|----------|--------|
| `phishguard:get-state` | — | banner, popup | `TabState` `{level, reason, domain, allowlisted}` | none. Sender tab, else active tab (popup). |
| `phishguard:allowlist-list` | — | popup | `string[]` (sorted eTLD+1) | none |
| `phishguard:allowlist-add` | `{domain, url?}` | warning, banner, popup | `true` | trust domain; if `url` present (warning flow) navigate the sender tab to it |
| `phishguard:allowlist-remove` | `{domain}` | popup | `true` | forget domain |
| `phishguard:proceed` | `{url}` | warning | `true` | arm ONE-SHOT bypass for (senderTab, url), navigate there. Badge stays red. Never persisted. |
| `phishguard:back` | — | warning | `true` | `tabs.goBack`; fallback: close the tab. Arms the back-suppression (below). |

Unknown/malformed messages get `undefined` — pages can't crash the background.
Web pages themselves cannot message us (no `externally_connectable`); only our
own pages and content script can.

**The back-suppression (Chrome quirk).** `tabs.update` cannot replace a history
entry, so after a block the tab history is `[prev, phish, warning]` and "back"
would land on the phishing page → re-block → loop. `phishguard:back` therefore
arms `backSuppress[tabId] = blockedUrl`; when that exact URL re-commits, the
controller answers with a second `goBack` instead of a warning. One-shot, voided
by any other navigation. On Firefox the blocking redirect kept the phishing page
out of history entirely, so the flag never matches — same code, no special case.

## State ownership

| State | Where | Survives SW death? | Loss is… |
|-------|-------|--------------------|----------|
| per-tab `Verdict` (badge/popup/banner) | controller memory | no | safe: next nav re-evaluates; popup shows the empty "ok" state |
| proceed bypass / back suppression | controller memory | no | safe: worst case, one extra warning |
| user allowlist | `storage.local` (`UserAllowlist`, mirror + `onChanged`) | **yes** | n/a |
| cert cache (Firefox) | entry memory (`Map`, crudely bounded) | no | safe: cert is corroborative only |

**Rule: never put state in the controller whose loss would be dangerous.** MV3
kills the worker whenever it likes; everything in memory must be safely
re-derivable. Durable state goes through `storage` (allowlist pattern).

**Fail-open rule.** If init fails (missing artifact, storage error) navigation is
NEVER blocked and messages answer `undefined` (every UI page has a standalone
fallback). Detection being down is loud in the console, silent for browsing —
same philosophy as `safeAnalyze` in the orchestrator.

## Chrome vs Firefox

| | Chrome (MV3 SW) | Firefox (MV3 event page) |
|---|---|---|
| Navigation hook | `webNavigation.onCommitted` — page already committed, **may flash briefly** before redirect | blocking `onHeadersReceived` — headers in, body never delivered, **no flash** |
| Block mechanics | `tabs.update` → phishing stays in tab history → back-suppression | `{redirectUrl}` replaces the navigation |
| Certificate | none — `NullCertSource` (a CT-log query would be an external request; excluded by the "zéro requête externe, JAMAIS" decision, CLAUDE.md) | `LocalCertSource`: `getSecurityInfo` reads the live cert of the connection **inside the same blocking listener** — zero extra request, facts available for this very navigation |
| Extra permissions | `webNavigation` | `webRequest`, `webRequestBlocking`, `host_permissions` (Firefox MV3 treats host permissions as opt-in — grant them in about:addons → Permissions if blocking doesn't work) |

## Packaged data (`data/`)

`shared/load-deps.ts` `DATA_PATHS` names the packaged paths; `tools/build-ext.ts`
`DATA_SOURCES` maps them to repo sources — **one constant, both sides, can't drift**.

| Packaged path | Source | Produced by |
|---|---|---|
| `data/feature-assets.json` | `train/artifacts/` | training pipeline (bigrams from TRAIN split) |
| `data/cnn_model.json`, `data/cnn_meta.json` | `train/artifacts/` | `python3 train/train_cnn.py` (meta carries the recalibrated **threshold** — the single source of truth, never hardcoded) |
| `data/kanon/prefixes.json`, `data/kanon/buckets.json` | `dist/kanon/` | `npm run build:kanon` |
| `data/popular-domains.json` | generated at build | `build-ext` via `loadPopularDomains` (Tranco top-100k minus PSL-private wildcard hosts — the SAME filter as the eval, invariant) |

ML backend note: the extension runs the **pure-TS `CnnModel`** (~17 ms/URL —
irrelevant per navigation). `onnxruntime-web` (~10 MB of wasm + an offscreen
document on Chrome) is a possible future optimization, wired behind the same
`Classifier` interface via `shared/onnx-cnn-classifier.ts`, not a v1 need.

## Build & load

```bash
npm run build:ext            # both → dist/chrome, dist/firefox
npm run build:ext:chrome     # or one
```

Prereqs (checked with explicit errors): trained CNN artifacts, `npm run
build:kanon`, `train/data/tranco.txt`.

- **Chrome**: `chrome://extensions` → *Mode développeur* → *Charger l'extension
  non empaquetée* → `dist/chrome`.
- **Firefox**: `about:debugging#/runtime/this-firefox` → *Charger un module
  complémentaire temporaire* → `dist/firefox/manifest.json`. If nothing blocks,
  check host permissions (about:addons → PhishGuard → Permissions).

Manual test of the `caution` banner on a page that actually loads:
```
echo "127.0.0.1 secure-amazon-update.com" | sudo tee -a /etc/hosts # once
npm run serve:caution
```
(See `tools/serve-caution.py` — serves a harmless local
page behind a URL whose exact form verdicts `caution`; instructions, /etc/hosts
line and the expected Chrome-vs-Firefox outcomes are in its header).

Bundling gotchas (already handled in `build-ext.ts`, listed so nobody "fixes"
them away): `process.env.PHISHGUARD_DEBUG` is `define`d out (no `process` in a
worker); `node:crypto` is external (dead code in browsers — `globalThis.crypto`
wins); output is iife (Chrome SW and Firefox event page both load plain scripts).

## How to add a feature

**A new detection engine.** Lives in `core/engines/` + `buildEngines` — nothing
in `platform/` changes unless it needs a shipped artifact (next recipe) or a
platform data source (follow the `certSource` pattern: injected dep in
`EngineDeps`, per-platform impl). Then: behavioral validation on `eval:system`
BEFORE trusting it (CLAUDE.md invariant), and decide its `bypassableByAllowlist`
stance explicitly.

**A new UI ↔ background message.** (1) Add the variant to `PhishguardMessage`
and handle it in `BackgroundController.onMessage`; (2) test it in
`test/background.test.ts`; (3) send it from the `ui/*.js` page (keep the
standalone fallback pattern); (4) add the row to the table above.

**A new shipped artifact.** (1) `DATA_PATHS` in `shared/load-deps.ts` +
consume it in `loadEngineDeps`; (2) `DATA_SOURCES` in `tools/build-ext.ts`;
(3) extend `test/load-deps.test.ts`. Rebuild. That's all — the entries fetch
whatever `DATA_PATHS` names.

**A new user-facing surface.** Compute everything displayable in a typechecked
`platform/shared/` module from the `Verdict` (like `surface.ts`); render it in a
dumb `ui/` file (query-string fallback for standalone previews); feed it via
`get-state` or a new message. Never let a content script read page content.

**Changing navigation/redirect behavior.** Controller + its tests only. If an
entry file needs more than "call the controller, apply its answer", the design
is wrong.

## Known limitations (v1, accepted)

- Chrome: brief flash of the phishing page before the redirect (MV3 ceiling).
- SW death between navigation and popup click → popup shows the empty "ok"
  state for that tab (`storage.session` mirror = possible future hardening).
- Banner ✕ hides the banner for the current page view ONLY — it reappears on
  every load. Not a bug: deliberate UX (user decision, 2026-07); the only
  permanent silence is the allowlist (« Approuver ce site »).
- Verdicts are per main-frame navigation; iframes are not evaluated.
