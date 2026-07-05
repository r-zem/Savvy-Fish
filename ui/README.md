# ui

Phase 5 surfaces — the pages/scripts the user actually sees. Shared across both
platforms. **Deliberately outside the TS typecheck** (`tsconfig.json` `include`
omits `ui/`): these are *dumb renderers*. All the decision logic (which signal,
plain-language reason, badge colour) lives in typechecked, unit-tested
`platform/shared/*` and `core/*`. Current visuals are a **draft** — this is where
Phase 6 polish (logo, brand colours, final copy) happens.

## Usage

To see these surfaces in the REAL extension (engine wired, live verdicts):

```bash
npm run build:ext        # assembles dist/chrome and dist/firefox
```

- **Firefox**: open `about:debugging#/runtime/this-firefox` → *Charger un module
  complémentaire temporaire…* → pick `dist/firefox/manifest.json`. If nothing
  blocks, grant host permissions in about:addons → PhishGuard → Permissions.
- **Chrome**: open `chrome://extensions` → enable *Mode développeur* → *Charger
  l'extension non empaquetée* → pick the `dist/chrome` **folder**.

After editing anything in `ui/`, re-run `npm run build:ext` and hit the reload
button on the extension. To iterate on look & feel *without* that cycle, use the
standalone previews below (`ui:warning-preview` — no browser reload needed).
How it is all wired (messages, background) lives in `platform/README.md`.

## Files

| File | Surface | Shown on |
|------|---------|----------|
| `warning.html` + `warning.js` | Full-page block interstitial | `block` verdict (tab redirected here) |
| `banner.js` + `banner-demo.html` | Dismissible top banner (content script) + a demo host page | `caution` verdict |
| `popup.html` + `popup.js` | Toolbar popup: status + allowlist manager | click on the extension icon |

Data reaches these pages locally only — a query string in the previews, a runtime
message from the background in the real extension. Nothing goes to the network,
and the banner content script **never reads page content and stores nothing**
(it only writes its banner).

---

## Customization map (for the UI designer)

“I want to change X” → edit here. Most changes are plain HTML/CSS. A few strings
and the colour palette live in code files (`.js` / `.ts`) because the same values
are reused across surfaces — those are called out explicitly.

### Logo / branding

**Brand assets live in `ui/assets/`** — this is the only source of truth now
(the old `ui/logo/` + `ui/icons/` split is gone):

- `ui/assets/png/savvy-fish-icon-{16,32,48,128,512}.png` — toolbar/extension
  icons. The manifests (`platform/chrome/manifest.json`,
  `platform/firefox/manifest.json`) reference these directly at
  `ui/assets/png/savvy-fish-icon-*.png`; `build-ext.ts` copies the whole
  `ui/assets/` folder verbatim into `dist/<browser>/ui/assets/` — nothing to
  regenerate, nothing else to edit.
- `ui/assets/png/savvy-fish-mark.png` / `savvy-fish-scene.png` — larger raster
  renders (store listing, marketing) if a raster is needed instead of the SVG.
- `ui/assets/svg/savvy-fish-{icon,mark,scene,wordmark}.svg` — vector sources,
  useful for any new size or an in-page `<img>` (crisp at any resolution).

To swap the brand entirely: replace the files in `ui/assets/png/` and
`ui/assets/svg/` with the new set (same filenames), then `npm run build:ext`
to refresh `dist/chrome` & `dist/firefox`.
`tools/make-icons.sh` / `npm run make:icons` (crop-a-raw-logo-into-ui/icons/)
is stale against this new layout — not wired to `ui/assets/`, left as-is for
now.

**In-page logo**:
- **Popup**: wired — `popup.html` shows `assets/svg/savvy-fish-wordmark.svg`
  above `<div class="status">` (the `.wordmark` rule in its `<style>` block).
- **Interstitial**: not wired yet. Insert an `<img>` in `warning.html`, just
  inside `<main>`, above `<h1 id="title">`.
- **Banner**: not wired yet. `ui/banner.js`, in `build()` — prepend an `<img>`
  before the `msg` span (it is built in JS, not HTML; see the note on the
  banner below).

Reference it with a runtime-safe path in the real extension
(`chrome.runtime.getURL("ui/assets/svg/savvy-fish-mark.svg")` or the `png/`
equivalent); a plain relative `src` is fine for the standalone previews.

### Colours

| What | File | Where exactly |
|------|------|---------------|
| Interstitial background / card / buttons | `warning.html` | the `<style>` block (`body`, `main`, `.primary`, `.trust`, `.escape a`) |
| Caution banner bg / text | `ui/banner.js` | `build()` → the `bar.style.cssText` array (`background:#f59e0b`, `color:#1f2937`) and `styleButton()` |
| Popup status dot (green/orange/red) | `ui/popup.js` | the `COLORS` object |
| Popup layout colours | `popup.html` | the `<style>` block |
| **Toolbar badge** (green/orange/red pill on the icon) | `platform/shared/surface.ts` | the `BADGES` object — **this file IS typechecked**, so `npm run check` must still pass after editing |

> ⚠️ Palette duplication (draft): the green/orange/red triple lives in **both**
> `popup.js` `COLORS` and `surface.ts` `BADGES`. Change both to keep them in sync.
> Centralizing the palette is a Phase-6 polish task.

### Text / wording

| What | File | Where exactly |
|------|------|---------------|
| Interstitial title + static copy | `warning.html` | `<h1 id="title">`, the “Adresse bloquée :” label, the escape-hatch sentence |
| Interstitial *allowlisted* title + message | `ui/warning.js` | the `if (allowlisted) { … }` block (`$("title")`, `$("reason")`) |
| Interstitial button labels | `warning.html` | `#back`, `#trust`, `#continue`, `#continue2` |
| Banner message + button labels | `ui/banner.js` | `msg.textContent`, `approve.textContent`, `close` |
| Popup status labels (ok/caution/block) | `ui/popup.js` | the `LABELS` object |
| Popup button / section labels | `popup.html` | `#toggle-trust`, the `<h2>`, `#allowlist-empty` |
| **Reason phrases** (“imite une marque connue”, “base de sites connus”, …) | `platform/shared/warning.ts` | `reasonText()` — the per-signal mapping. **Typechecked**: `npm run check` must pass. This one string source feeds the interstitial, the banner AND the popup. |

So: purely visual tweaks are self-contained in `warning.html` / `popup.html`.
Colours and short labels used across surfaces sit in clearly-named constants in
the `.js` files. The human *reason* sentences are shared logic in
`platform/shared/warning.ts` (edit once, it updates everywhere).

### Note on the banner
`ui/banner.js` builds its DOM in JavaScript (it is injected into arbitrary pages
as a content script, so it can’t ship an HTML file). Styling and text are inline
in `build()`. Keep the privacy rule intact: the script may only **write** the
banner — it must never read the host page’s content, and it stores nothing.
Deliberate UX (user decision, 2026-07): the ✕ hides the banner for the current
page view ONLY — it reappears on every load. The only permanent silence is
« Approuver ce site » (allowlist). Do not “fix” this by re-adding a dismissal
memory.

---

## Previewing on a real verdict

`warning.html` / `banner` / `popup` are validated by eye. To preview them on a
**real** engine verdict (the tool runs the URL through `buildEngines` +
`evaluateUrl` and prints ready `file://…` URLs + the badge):

```bash
npm run ui:warning-preview -- "https://appleid-login-secure.co/verify"       # caution: popup + banner
npm run ui:warning-preview -- "https://account-security-check.info/verify"   # block: popup + interstitial
npm run ui:warning-preview -- "https://example.com"                          # ok: popup (green)
npm run ui:warning-preview -- "https://account-security-check.info/verify" --allowlisted   # "approved yet blocked"
```

Open the printed URLs in a browser. To check the banner’s **✕ behaviour**:
close it then reload — it must REAPPEAR (no dismissal memory; permanent silence
goes through « Approuver ce site » only). `--allowlisted`
(or `ALLOWLISTED=1`) shows the interstitial’s blunter “you approved this, but it’s
now flagged” variant (no trust button).

Still to do here: Phase 6 polish (logo, brand colours, final copy, real icons).
