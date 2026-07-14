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
                      │  skip: extension pages / non-http(s) / temporary pause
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

### Post-load DOM corroboration (the only page-content read)

The address is judged at navigation time; the PAGE can corroborate afterwards
(suggestion #1, 2026-07-13). When the verdict already cleared the privacy gate
(score ≥ gate, not blocked, not allowlisted/familiar), `get-state` answers with
`wantDomFacts: true`; `ui/banner.js` then — and ONLY then — reads two structural
facts from the DOM (where the password forms post, `document.title`) and sends
`phishguard:dom-facts`. The controller sanitizes and scores them in core
(`core/engines/dom-signals.ts`, pure + tested), corroborates the cached verdict
(`corroborate` in `core/score.ts` — noisy-OR, monotone: a verdict can only go
UP), refreshes the badge, and on a promotion to `block` navigates the tab to the
interstitial via `tabs.update` (both platforms — the page is already loaded, so
Firefox's blocking redirect is not available here). Ordinary browsing is never
probed; the facts go to our local background only, are never stored, and never
touch the network. The DOM scorer is NOT an engine in `buildEngines`: at
navigation time the DOM does not exist yet — the flow is verdict first, facts
second. Offline benches have no DOM, so eval numbers are untouched by
construction (validation is by real use, like the cert engine).

## Module map

| File | Role | Tested by |
|------|------|-----------|
| `shared/background.ts` | **The controller.** Per-tab verdict cache, one-shot proceed bypass, one-shot back-suppression, badge, all message handling. Owns the message contract types (`PhishguardMessage`, `TabState`, `UrlCheckResult`). | `test/background.test.ts` |
| `shared/load-deps.ts` | Packaged `data/` artifacts → `EngineDeps` (CNN, kanon, popular domains). Owns `DATA_PATHS`. | `test/load-deps.test.ts` |
| `shared/webext.ts` | Minimal WebExtensions typing + `BrowserAdapter` impl + the listeners identical on both platforms (messages, tab cleanup). Dumb glue — keep it logic-free. | — (glue) |
| `shared/warning.ts` | `Verdict` → interstitial params / warning URL. | `test/warning.test.ts` |
| `shared/surface.ts` | `Verdict` → badge spec / human reason. | `test/surface.test.ts` |
| `shared/user-allowlist.ts` | Durable allowlist: `storage.local` + sync in-memory mirror. Also exports the shared `getStorage()` slice. | `test/user-allowlist.test.ts` |
| `shared/severity.ts` | Popup « Protection » setting → engine: reads `phishguard.severity` at init + `storage.onChanged`, forwards via `controller.setSeverity()` (→ `Engine.setSeverity?`, today the ML engine). The popup WRITES the key directly — no message. Default/invalid → `medium`, the calibrated point. | `test/severity.test.ts` |
| `shared/pause.ts` | Temporary pause: **`PAUSE_DURATION_MS`** (1 h — THE product constant, not a setting/flag; change it there if we change our mind) + `PauseState` (deadline in `storage.local` `phishguard.pauseUntil`, sync in-memory mirror + `onChanged` resync — allowlist pattern). Written background-side on the popup's `phishguard:pause*` messages. | `test/pause.test.ts` |
| `chrome/background.ts` | Entry: init + `onCommitted` → controller → `tabs.update`. | — (thin) |
| `firefox/background.ts` | Entry: init + blocking `onHeadersReceived` → cert cache → controller → `redirectUrl`. | — (thin) |
| `firefox/local-cert-source.ts` | `getSecurityInfo` → `CertFacts` (pure part tested). | `test/cert.test.ts` |
| `tools/build-ext.ts` | Assembles `dist/<browser>/`: manifest + esbuild bundle + `ui/` + `icons/` + `data/`. | build fails loudly |

## Message contract

The normative definition is the `PhishguardMessage` / `TabState` types in
`shared/background.ts`; `test/background.test.ts` is the executable version.
Senders are the three dumb pages (`ui/warning.js`, `ui/banner.js`, `ui/popup.js`).
The background is NOT language-aware: `reason` strings travel in French and the
pages translate them at display time via `ui/i18n.js` (loaded before `banner.js`
by the manifests' `content_scripts`, by a `<script>` tag in the two HTML pages —
see `ui/README.md`, Language).

| `type` | Payload | Sender | Response | Effect |
|--------|---------|--------|----------|--------|
| `phishguard:get-state` | — | banner, popup | `TabState` `{level, reason, domain, allowlisted, wantDomFacts?}` | none. Sender tab, else active tab (popup). `wantDomFacts` asks the banner content script for the DOM probe (see below). |
| `phishguard:dom-facts` | `{url, facts}` | banner (content script) | fresh `TabState` | sent ONLY when `get-state` answered `wantDomFacts` (verdict past the privacy gate). The facts (password-form actions, title) are sanitized and scored in core (`core/engines/dom-signals.ts`), then CORROBORATE the tab's cached verdict — monotone, can only raise it. Badge refreshed; promotion to `block` navigates the tab to the interstitial. Stale (`url` ≠ cached verdict's), unsolicited, duplicate, paused or allowlisted → ignored; the reply is always the tab's fresh state (the banner renders the FINAL level). |
| `phishguard:allowlist-list` | — | popup | `string[]` (sorted eTLD+1) | none |
| `phishguard:allowlist-add` | `{domain, url?}` | warning, banner, popup | `true` | ORDINARY trust (silences suspicion only); if `url` present (warning flow) navigate the sender tab to it |
| `phishguard:allowlist-override-add` | `{domain, url?}` | warning | `true` | REINFORCED trust past a blocklist match (behind two checkboxes) — also silences the blocklist durably; then navigate. See the two-tier allowlist. |
| `phishguard:allowlist-remove` | `{domain}` | popup | `true` | forget domain (both tiers) |
| `phishguard:allowlist-export` | — | popup | `{format, version, exportedAt, trusted, overrides}` | none — snapshot of the two tiers; the popup downloads it as `.json`. Format owned by `user-allowlist.ts` (`ALLOWLIST_EXPORT_FORMAT`). |
| `phishguard:allowlist-import` | `{data}` (parsed JSON of a user-picked file) | popup **in a tab** | `{added}`, or `undefined` when the file is not an allowlist export (`parseAllowlistExport`) | MERGE into both tiers — never removes; an override entry regains its reinforced tier (restoring a backup, the friction was paid at creation). `added` = domains not trusted before. The anchored popup never opens the picker itself (the OS file dialog closes the panel — Firefox/Linux — and the change event dies with it): its Import button opens `ui/popup.html?import=1` in a tab, where the picker is safe. |
| `phishguard:allowlist-clear` | — | popup | `true` | empty BOTH tiers. The confirmation is the popup's inline two-step (native `confirm()` is unreliable in popups). |
| `phishguard:proceed` | `{url}` | warning | `true` | arm ONE-SHOT bypass for (senderTab, url), navigate there. Badge stays red. Never persisted. |
| `phishguard:back` | — | warning | `true` | `tabs.goBack`; fallback: close the tab. Arms the back-suppression (below). |
| `phishguard:check-url` | `{url}` | popup | `UrlCheckResult` `{level, domain, reason, detail, engine}`, or `{level:"invalid"}` for unevaluable input | none — evaluates a TYPED address (check bar) through the same `evaluateUrl` as a navigation (allowlist + P3 + engines), with zero side effects: no verdict cache, no badge, no redirect. Schemeless input gets `https://` prepended. |
| `phishguard:pause` | — | popup | `PauseInfo` `{until, durationMs}` | suspend the WHOLE protection — blocklist included (the pause replaces uninstalling; no allowlist-style asymmetry, it is time-bounded instead) — for `PAUSE_DURATION_MS` (`shared/pause.ts`, 1 h). Deadline persisted (`phishguard.pauseUntil`); automatic resume at expiry, checked per navigation (no timer). `check-url` stays live (explicit user request). Applies to subsequent navigations (cached verdicts keep their badge). |
| `phishguard:pause-clear` | — | popup | `true` | resume protection now (the same popup button while paused) |
| `phishguard:pause-state` | — | popup | `PauseInfo` `{until, durationMs}` (`until` 0 = not paused) | none — `durationMs` is how the popup labels its button (« 1 h ») from the single constant |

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
| protection level | `storage.local` (`phishguard.severity`, written by the popup; background re-reads at init + `onChanged` — `shared/severity.ts`) | **yes** | n/a (re-applied at every init; cached verdicts keep the level they were computed at, re-navigation re-evaluates) |
| pause deadline | `storage.local` (`phishguard.pauseUntil`, written by `PauseState` background-side on the popup's messages; re-read at init + `onChanged`) | **yes** | n/a (an expired timestamp is inert — expiry IS the resume) |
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
| `data/cnn_url_model.json`, `data/cnn_url_meta.json` | `train/artifacts/` | `bash train/run-url-train.sh` — URL-CNN family for the corroborative `ml-url-lookalike` engine (its meta carries ITS OWN threshold/thresholds/percentiles and `max_url_len`=256) |
| `data/kanon/kanon.bin` | `dist/kanon/` | `npm run build:kanon` (compact binary: sorted 8-byte truncated hashes, searched in place — serves both the prefix filter and the exact confirmation; ~1 MB vs ~12 MB for the old JSON pair) |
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
stance explicitly. Exception: a signal that only exists AFTER the page loads
cannot be a `buildEngines` engine — follow the `dom-signals` pattern instead
(pure scorer in `core/engines/`, corroboration via `phishguard:dom-facts`).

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
`get-state` or a new message. A content script may read page content in exactly
ONE flow: the on-demand DOM probe above (background-solicited, post-suspicion,
two structural facts, interpretation in core) — never by default, never for
rendering.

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
- The DOM probe runs once, at `document_idle`, main frame only: a kit that
  renders its form later (or inside an iframe) escapes the corroboration —
  the URL engines still cover it. (Suggestion #2, the password-focus alert,
  would be the event-driven follow-up.)

## Pre-store hardening (DONE — 2026-07-13)

- **The controller navigates only to the web.** `isNavigableUrl()` (background.ts)
  gates every URL arriving by message — `phishguard:proceed`,
  `phishguard:allowlist-add`, `phishguard:allowlist-override-add` — on
  `http:`/`https:` before it can reach `tabs.update`. Defence in depth: only our
  own pages can message us (no `externally_connectable`) and browsers already
  refuse `javascript:`/`data:` top-level navigations from `tabs.update` — but
  warning.html reads its params from the query string, so the URL is attacker-
  shaped input by construction. A rejected `proceed` also leaves the one-shot
  bypass **unarmed** (locked by `test/background.test.ts`, "navigation guard").
  Note `allowlist-add` still records the trust decision and merely skips the
  navigation: the two are independent.
- **`ui/warning.html` is web-accessible on Firefox only.** Firefox needs it (a
  blocking `redirectUrl` to an extension page must be web-accessible); Chrome
  reaches the interstitial with `tabs.update` from the background — an
  extension-initiated navigation, which `web_accessible_resources` does not
  govern (it governs access **from a web page**). Exposing it on Chrome would let
  any site replay our warning screen in an iframe and fingerprint the extension.
  Chrome's entry now lists only what a web page actually loads: `ui/i18n.js` and
  the assets the banner content script injects.
  ⚠️ **Unverified in a real Chrome.** A headless harness could not drive tabs
  (even the positive control failed), so this rests on the documented semantics,
  not on a measurement. Check once: block a site in Chrome → the interstitial
  must still appear. If it comes up blank, put `ui/warning.html` (+ `ui/warning.js`)
  back into `platform/chrome/manifest.json`'s `web_accessible_resources`.
