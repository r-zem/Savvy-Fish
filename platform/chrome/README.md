# platform/chrome

MV3 glue. Imports everything from `core/` and adds zero detection logic.

- **blocking**: `declarativeNetRequest` dynamic rule / redirect to the warning page on a `block` verdict.
- **certificate**: uses `CtLogCertSource` from `core/cert/ct-source.ts` (queries crt.sh; leaks the hostname, which is why the orchestrator only runs it on already-suspicious domains).
- **ML host (Phase 4)**: an offscreen document running ONNX Runtime Web.

## Interstitial wiring (Phase 5.2)

The service worker owns the single `UserAllowlist` instance
(`platform/shared/user-allowlist.ts`) and injects it into `evaluateUrl`. On a
`block` verdict it redirects the tab to
`buildWarningUrl(chrome.runtime.getURL("ui/warning.html"), verdict)`
(`platform/shared/warning.ts`) — the verdict rides in the query string, 100% local.

It then handles the messages the page posts back (`ui/warning.js`):

- `phishguard:back` — close/return the tab to safety.
- `phishguard:proceed { url }` — add `url`'s tab to a **session bypass set** so the
  re-navigation isn't re-blocked into a loop, then navigate. The bypass is
  per-tab/session and never persisted (unlike the allowlist).
- `phishguard:allowlist-add { domain, url }` — `userAllowlist.add(domain)` (persists
  + syncs the mirror via `storage.onChanged`), then navigate. Not offered when the
  verdict was already `userAllowlisted` (a confirmed blocklist hit).

## Non-blocking surfaces (Phase 5.3)

Same shared glue, `platform/shared/surface.ts`. The worker keeps the last
`Verdict` per tab and, on each navigation, sets the toolbar badge with
`badgeForVerdict(verdict.level)` (`chrome.action.setBadgeText/BackgroundColor`).
The `caution` banner content script (`ui/banner.js`, registered in the manifest)
and the popup (`ui/popup.html`) talk to the worker:

- `phishguard:get-state` → `{ level, reason, domain, allowlisted }` for the tab
  (`reason` = `verdictReason(verdict)`, `allowlisted` = `userAllowlist.has(domain)`).
- `phishguard:allowlist-list` → `userAllowlist.list()`.
- `phishguard:allowlist-add|remove { domain }` → mutate `userAllowlist`.

Privacy: the banner content script only WRITES a banner into the DOM and
reads/writes its own `sessionStorage` dismissal key — it never reads page content
(minimal host permissions, no browsing data off-device).
