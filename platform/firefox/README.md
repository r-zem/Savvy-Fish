# platform/firefox

The more capable build. Imports the same `core/`.

- **blocking**: the blocking `webRequest` API.
- **certificate**: `local-cert-source.ts` reads the live cert via `getSecurityInfo` during `onHeadersReceived` and caches it by hostname. No extra network request -> no leak. This is why the Firefox privacy budget is 0 even on phishing.

## Interstitial wiring (Phase 5.2)

Same shared pieces as Chrome: the background owns the `UserAllowlist`
(`platform/shared/user-allowlist.ts`, `browser` API preferred) and, on a `block`
verdict, redirects the tab to
`buildWarningUrl(browser.runtime.getURL("ui/warning.html"), verdict)`
(`platform/shared/warning.ts`). It handles the same three messages from
`ui/warning.js` — `phishguard:back`, `phishguard:proceed { url }` (session bypass
set so the retry isn't re-blocked), `phishguard:allowlist-add { domain, url }`.

## Non-blocking surfaces (Phase 5.3)

Identical to Chrome, `browser.*` APIs: per-tab `Verdict` cached in the background,
badge set via `badgeForVerdict` (`browser.action.setBadgeText/BackgroundColor`),
and the same messages from `ui/banner.js` (caution banner content script) and
`ui/popup.html` — `phishguard:get-state`, `phishguard:allowlist-list`,
`phishguard:allowlist-add|remove`. See `platform/chrome/README.md` for the details.
The banner content script only writes the DOM + its `sessionStorage` dismissal
key; it never reads page content.
