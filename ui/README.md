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
  blocks, grant host permissions in about:addons → Savvy Fish → Permissions.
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
| `popup.html` + `popup.js` | Toolbar popup: check-an-address bar + status + allowlist manager (with `.json` export / import / clear-all under the list) + temporary-pause button (30 min, one click — see below) + settings sub-view (gear button) | click on the extension icon |
| `i18n.js` | No surface of its own: the fr/en dictionaries + `PGI18N` helpers, loaded BEFORE each script above (see **Language**) | — |

Data reaches these pages locally only — a query string in the previews, a runtime
message from the background in the real extension. Nothing goes to the network,
and the banner content script **stores nothing and reads page content in exactly
one case**: when the background asks for the two structural DOM facts because the
address alone already looked suspicious (`wantDomFacts` — see
`platform/README.md`, « Post-load DOM corroboration »). Ordinary pages are never
probed; otherwise it only writes its banner.

---

## Customization map (for the UI designer)

“I want to change X” → edit here. Most changes are plain HTML/CSS. A few strings
and the colour palette live in code files (`.js` / `.ts`) because the same values
are reused across surfaces — those are called out explicitly.

### Logo / branding

**Brand assets live in `ui/assets/`** — this is the only source of truth now
(the old `ui/logo/` + `ui/icons/` split is gone):

- `ui/assets/png/icon-{16,32,48,128,512}.png` — toolbar/extension icons. The
  manifests (`platform/chrome/manifest.json`, `platform/firefox/manifest.json`)
  reference these directly at `ui/assets/png/icon-*.png`; `build-ext.ts` copies
  the whole `ui/assets/` folder verbatim into `dist/<browser>/ui/assets/` —
  nothing to regenerate, nothing else to edit.
- `ui/assets/png/wordmark-light.png` / `wordmark-dark.png` — the horizontal
  logo + "SavvyFish" wordmark, one per theme. **`-light` = dark ink on a white
  background (for light UI); `-dark` = white ink on the brand purple-black
  `#211a3a` (for dark UI).** The popup picks one automatically (see below).
- `ui/assets/png/settings_light.png` / `settings_dark.png` — the gear icon of
  the popup's settings button, one per theme (same `_light` = dark glyph /
  `_dark` = light glyph convention; transparent background). Wired as the
  `--settings-icon` CSS token in `popup.html` — swap the files, keep the names.
- `ui/assets/png/sun_{light,dark}.png` / `moon_{light,dark}.png` — the Jour/Nuit
  icons of the theme switch (same convention). Wired as the `--sun-icon` /
  `--moon-icon` tokens, rendered by the `.ico` spans in `#theme-seg`.
- `ui/assets/png/{one,two,three}_hook_{light,dark}.png` — the hooked-fish icons
  of the protection switch (same convention). Wired as `--hook{1,2,3}-icon`
  tokens in `#severity-seg`. Semantics: MORE fish caught = LIGHTER filtering
  (3 fish = Réduite, 1 fish = Renforcée). Rendered in a 20px box (vs 15px
  for sun/moon) because the fish glyphs fill only ~68 % of their canvas — if
  you redraw them with tighter margins, drop the size override in `popup.html`.
- `ui/assets/png/info_{light,dark}.png` — the (i) badge next to the Protection
  label (same convention), wired as the `--info-icon` token (`.info` span);
  hovering it shows a native tooltip explaining the protection trade-off.
- `ui/assets/png/fish.png` / `scene.png` — larger raster renders (store listing,
  marketing) if a raster is needed instead of the SVG.
- `ui/assets/png/fish_hesitating.png` — the mascot eyeing a baited hook
  (transparent background, 1000×891). Used by the interstitial (`warning.html`,
  `.mascot`) in place of a warning-sign glyph — keep it modest (~150px wide).
- `ui/assets/png/fish_search.png` — the searching mascot (64×64, transparent
  background, a SINGLE file that reads well on BOTH themes — no `_light`/`_dark`
  pair). Used as the submit-button glyph of the popup's check-an-address bar
  (`.check-btn` in `popup.html`, plain `background-image`, no CSS token needed).
- `ui/assets/png/fish_wondering.png` — the puzzled mascot (transparent
  background, 744×378, wide format). Used by the caution banner (`ui/banner.js`,
  the `fish` img, 34px tall) in place of the old ⚠️ emoji. Loaded via
  `runtime.getURL` in the real extension (`ui/assets/png/*` is in
  `web_accessible_resources` on both platforms — keep it there), relative
  path in the standalone demo.
- `ui/assets/svg/{icon,fish,scene}.svg` — vector sources, useful for any new
  size or an in-page `<img>` (crisp at any resolution).

To swap the brand entirely: replace the files in `ui/assets/png/` and
`ui/assets/svg/` with the new set (same filenames), then `npm run build:ext`
to refresh `dist/chrome` & `dist/firefox`.
`tools/make-icons.sh` / `npm run make:icons` (crop-a-raw-logo-into-`ui/icons/`)
is stale against this layout — not wired to `ui/assets/`, left as-is for now.

**In-page logo**:
- **Popup**: wired — `popup.html` shows the wordmark above `<div class="status">`
  as `<div class="wordmark" role="img">`, a fixed 104×28 box whose
  `background-image` is the `--wordmark` token (swapped light/dark, see **Dark
  mode**). Background-image, not `<picture>`, because it must react to a JS-set
  `data-theme` too. Both PNGs are 476×128, so the box never shifts. The wordmark
  is **no longer a link** (2026-07-10) — the savvyfish.eu link moved to a
  discreet `<a class="site-link">savvyfish.eu</a>` pinned at the very bottom of
  the popup (small, `--muted`, opacity `.7`, underlined on hover). Plain `<a>`,
  no JS wiring.
- **Interstitial**: wired (2026-07-09 restyle). `warning.html` opens with a
  `.brand` strip in the brand purple-black `#211a3a` (the exact baked background
  of `wordmark-dark.png`, so the logo shows no box — same trick as the popup
  dark surface) holding the wordmark `<img>` + a small uppercase tag. The
  hesitating-fish mascot (`fish_hesitating.png`, `.mascot`) sits right of the
  headline, replacing the old ⚠️ emoji (decorative, `aria-hidden`).
- **Banner**: wired (2026-07-09 restyle) — no wordmark image (too tall for a
  slim bar); the brand is the `fish_wondering.png` mascot + a bold
  « Savvy Fish : » lead-in before the message, both built in `build()` in
  `ui/banner.js` (DOM built in JS, not HTML; see the note on the banner below).

Reference it with a runtime-safe path in the real extension
(`chrome.runtime.getURL("ui/assets/png/wordmark-light.png")` or the SVG
equivalent); a plain relative `src` is fine for the standalone previews.

### Dark mode

Colours are CSS custom properties on `:root` (`--bg`, `--fg`, `--wordmark`,
`--settings-icon`, …); the light set is the default. Three things can flip them
to dark, **in priority order**:

1. **The user's explicit choice** — the Jour / Auto / Nuit switch in the settings
   sub-view (see below), persisted as `phishguard.theme` in `storage.local`
   (`localStorage` in the standalone preview). `popup.js` `applyTheme()` reads it
   FIRST; « Jour »/« Nuit » short-circuit all detection below — the working
   BYPASS for the Firefox limit (« Auto » itself is still wrong in the real
   popup, see **Known limit**). « Auto » (the default) falls through to:
2. **`@media (prefers-color-scheme: dark)`** on `:root:not([data-theme="light"])`
   — the automatic path. Works in Chrome (reads the OS theme) and in Firefox
   *when Firefox itself is in a dark theme*.
3. **`data-theme` on `<html>`, set by `popup.js`** (`applyTheme`) — the override
   path, which wins over the media query. It reads the real toolbar theme via
   `browser.theme.getCurrent()` and forces `dark`/`light`. This exists because
   Firefox derives `prefers-color-scheme` from its *own* theme, and on
   Linux/Snap that stays **light on a dark desktop** (Chrome reads the OS
   directly, so it is unaffected). Caveat: `getCurrent()` returns `{}` for
   Firefox's built-in Default/System/Dark themes (only *extension-supplied*
   themes carry colours), so this only helps when a third-party theme is active;
   on the built-in System theme, if Firefox reports light, « Nuit » (point 1)
   is the fix. Chrome has no `browser.theme.getCurrent` → it falls through to
   the media query (which already works).

The dark surface `#211a3a` is the exact baked background of `wordmark-dark.png`
(brand purple-black), so the logo blends with no visible rectangle — keep the two
in sync if either changes. `:root { color-scheme: light dark; }` lets native form
controls follow suit.

**Preview without fighting the browser theme:** `popup.html?theme=dark` (or
`?theme=light`) forces `data-theme` for eyeballing — combine with the demo query
params, e.g. `popup.html?theme=dark&level=caution&domain=exemple.com`.

The **interstitial** (`warning.html`) and **caution banner** (`ui/banner.js`) are
deliberately single-colour (red danger / amber caution) and stay identical in
both themes — that colour coding is the signal, not chrome.

**Known limit (Firefox), refined 2026-07-07:** in the REAL extension popup,
« Auto » still renders LIGHT on a dark desktop: Firefox derives
`prefers-color-scheme` for `moz-extension://` pages from the BROWSER theme
(light here), and `browser.theme.getCurrent()` gives `{}` on built-in themes —
no in-page signal (points 2–3 both dead). Beware: the standalone `file://`
preview is MISLEADING for this — file/web pages follow the « Website
appearance » content setting, so Auto looks fine there. Explicit « Jour » /
« Nuit » work everywhere (validated in the real popup 2026-07-07). Candidate
real fix for Auto, if it earns its place: relay
`matchMedia("(prefers-color-scheme: dark)")` from a content-script context
(`banner.js` already runs on every page and sees the RIGHT signal) through
`storage.local`, and have `applyTheme()` use it in Auto mode. In the meantime
the Auto position is simply REMOVED on Firefox (`noAutoTheme` in `popup.js`,
see the Theme bullet) — restore it there if that fix ever lands.

### Settings sub-view (gear button)

The popup has a **gear button pinned to the very top-right corner** (`.gear` in
`popup.html`). Its icon is the themed PNG pair `settings_light.png` /
`settings_dark.png` via the `--settings-icon` token — same mechanism as the
wordmark, so it follows both the media query and a JS-set `data-theme`. Clicking
it swaps `#view-main` for `#view-settings` (and back — plus a « ← Retour »
button); pure local toggle at the bottom of `popup.js`, no background message.

Settings implemented so far (sliding switches: `.seg` = 3 positions, `.seg-2`
modifier = 2; the knob `.seg-thumb` position IS the state, driven by
`data-value` — CSS in `popup.html`, generic wiring `segSet`/`segInit` in
`popup.js`):

- **Protection** (formerly « Sévérité ») — hooked-fish icons with tooltips
  « Réduite / Modérée / Renforcée » (left = 3 fish caught = light filtering,
  right = 1 fish = strict), persisted as `phishguard.severity`
  (`low`/`medium`/`high`, default `medium` — storage values unchanged by the
  rename). An (i) badge next to the label explains the trade-off in a native
  tooltip (text = the `title` attribute of the `.info` span in `popup.html`).
  **WIRED to the engine (2026-07-08)**: the background watches the key
  (`platform/shared/severity.ts`) and adjusts the ML engine — Renforcée lowers
  the ML threshold (written by `evaluate.py`), Réduite keeps the default
  threshold but caps « ML alone » at the caution banner (never the blocking
  interstitial). Details/chiffres: CLAUDE.md « Sévérité utilisateur ».
  *(Browser validation pending.)*
- **Theme** — sun / « Auto » / moon (left = jour, middle = auto, right = nuit).
  **On Firefox the Auto position is removed** (two-position switch; `noAutoTheme`
  in `popup.js` — Auto lies there, see **Known limit**; a stored `auto` is shown
  as Jour without rewriting storage). Preview that variant with
  `popup.html?browser=firefox`.
  The sun/moon are the themed `--sun-icon` / `--moon-icon` PNG pairs rendered
  by `.ico` spans (dimmed at 55 % when unselected; the buttons keep
  `aria-label`/`title` Jour/Nuit). Applied live, persisted as `phishguard.theme`
  (see **Dark mode**, point 1: read first by `applyTheme()`, « Auto » = the old
  detection). *(Validated in Firefox 2026-07-07, sun/moon icons included —
  except « Auto » in the real popup, which still renders light: see **Known
  limit** in Dark mode.)*
- **Language** — « Français / English », persisted as `phishguard.lang`.
  **WIRED (2026-07-09)**: switching re-renders the popup LIVE and the other
  surfaces pick the choice up on their next load. All the mechanics live in
  **`ui/i18n.js`** (single source of the user-visible copy, BOTH languages):
  - `PGI18N.t(lang)` — the static-copy dictionaries (`STRINGS.fr` / `.en`,
    per surface). The French baked into the HTML/JS is only the pre-JS
    fallback; the renderers always re-apply the dictionary — **edit copy in
    `i18n.js`, not in the pages**.
  - `PGI18N.reason(lang, text)` — translates the DYNAMIC sentences (reason
    headline + engine detail), which are authored in French on the typechecked
    side (`platform/shared/warning.ts` `reasonText()`, engines' `detail`) and
    arrive already rendered. Exact-match table + patterns for interpolated
    details; an unknown sentence shows as-is (graceful French fallback).
    `test/i18n.test.ts` LOCKS `reasonText()`'s sentences to the table — change
    the French there and the test fails until `i18n.js` follows. The engine
    `detail` templates are only mirrored (drift degrades EN to French):
    keep `i18n.js` in sync when touching them.
  - `PGI18N.load()` — resolves the choice: `storage.local` in the extension;
    `?lang=en` override then `localStorage` in the standalone previews.
  - Loading: `<script src="i18n.js">` before `popup.js` / `warning.js` /
    the demo page's own script; for the banner it is the first entry of the
    manifests' `content_scripts` array (both platforms) — keep that order.
  - Known residual: the toolbar **badge tooltip** (`surface.ts` `BADGES.title`)
    stays French — it lives background-side and the background is deliberately
    not language-aware.

Still planned here (or on a full options page if this outgrows the popup):

- …whatever else earns its place (e.g. per-surface toggles).

When a new setting lands, update this section — and the `platform/README.md`
message contract *if* it transits through the background (the theme does not).

### Colours

| What | File | Where exactly |
|------|------|---------------|
| Interstitial background / card / buttons | `warning.html` | the `<style>` block (`body` gradient, `main`, `.brand`, `.primary`, `.trust`, `.escape a`). Red stays the danger signal; the brand strip is `#211a3a` = the baked bg of `wordmark-dark.png` — keep the two in sync |
| Caution banner bg / text | `ui/banner.js` | `build()` → the `bar.style.cssText` array (vertical amber gradient `#fbbf24→#f59e0b→#e08b09`, the caution signal — keep `#f59e0b` as the reference orange; `color:#12232e` brand ink) and `styleButton()` (pill buttons, JS hover — inline styles only, no injected `<style>`) |
| Popup status dot (green/orange/red) | `ui/popup.js` | the `COLORS` object |
| Popup layout colours | `popup.html` | the `<style>` block |
| **Toolbar badge** (green/orange/red pill on the icon) | `platform/shared/surface.ts` | the `BADGES` object — **this file IS typechecked**, so `npm run check` must still pass after editing |

> ⚠️ Palette duplication (draft): the green/orange/red triple lives in **both**
> `popup.js` `COLORS` and `surface.ts` `BADGES`. Change both to keep them in sync.
> Centralizing the palette is a Phase-6 polish task.

### Text / wording

**Since the l10n (2026-07-09), ALL static user-visible copy lives in
`ui/i18n.js`** (`STRINGS.fr` / `STRINGS.en`, grouped per surface: `popup`,
`warning`, `banner`) — edit BOTH languages there; the French still baked into
`popup.html` / `warning.html` / `banner.js` is only the pre-JS fallback and is
overwritten at load. The demo host page (`banner-demo.html`) keeps its own
duplicated fr/en blocks (its copy has markup).

| What | File | Where exactly |
|------|------|---------------|
| Interstitial static copy (title, labels, buttons, override, escape hatch) + *allowlisted* variant | `ui/i18n.js` | `STRINGS.*.warning` (applied by `render()` in `warning.js`) |
| Banner message + button labels | `ui/i18n.js` | `STRINGS.*.banner` (applied in `build()` in `banner.js`; a mirrored fail-safe copy of the French sits inline in `banner.js` — keep in sync) |
| Popup copy (status labels, buttons, sections, settings labels & tooltips) | `ui/i18n.js` | `STRINGS.*.popup` (applied by `applyLang()` in `popup.js`) |
| **Reason phrases** (“imite une marque connue”, “base de sites connus”, …) | `platform/shared/warning.ts` | `reasonText()` — the per-signal mapping, FRENCH. **Typechecked**: `npm run check` must pass. Feeds the interstitial, the banner AND the popup. **Any change here must be mirrored in the `SENTENCES` table of `ui/i18n.js`** — `test/i18n.test.ts` fails otherwise. |
| Engine `detail` lines (percentile ML, lookalike, cert…) | `core/engines/*`, `core/cert/score-cert.ts` | authored in French; their EN mirrors are the `SENTENCES`/`PATTERNS` tables in `ui/i18n.js` (drift only degrades EN to French) |

So: purely visual tweaks are self-contained in `warning.html` / `popup.html`;
wording changes happen once in `ui/i18n.js` (both languages). The human *reason*
sentences are shared logic in `platform/shared/warning.ts` (edit once + mirror
the English in `i18n.js`).

### Note on the banner
`ui/banner.js` builds its DOM in JavaScript (it is injected into arbitrary pages
as a content script, so it can’t ship an HTML file). Styling and text are inline
in `build()`. Keep the privacy rule intact: the script **writes** the banner and
stores nothing; the single sanctioned page-content read is the on-demand DOM
probe (`collectDomFacts`, only when the background set `wantDomFacts` — contract
in `platform/README.md`). Never add another read, and never interpret the facts
in this file (that lives in `core/engines/dom-signals.ts`, typechecked + tested).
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

The popup's **check-an-address bar** (top of the main view) sends
`phishguard:check-url` to the background — same engines as a navigation, zero
side effects (contract: `platform/README.md`) — and renders ONE short coloured
line below the bar: green nothing-suspicious / amber caution / red danger with
the cause (reason headline + the ML percentile detail when the model is the
primary signal). Copy lives in `STRINGS.*.popup` (`check*` keys). Standalone
preview (no background): submit with
`popup.html?checklevel=block&checkreason=…&checkdetail=…&checkengine=ml` to
fake the answer; without those params the bar answers « Vérification
impossible ici. »

The popup's **temporary-pause button** (bottom of the main view) suspends the
whole protection — blocklist included — for 30 min with automatic resume; while
paused the button turns into « Reprendre la protection » above an amber status
line (time alone when the deadline is today, date added past midnight). The
duration in the label is formatted (min or h) from the background's `durationMs`
(`PAUSE_DURATION_MS` in `platform/shared/pause.ts` — change the constant, the
label follows). Copy: `STRINGS.*.popup` (`pause*` keys); contract:
`platform/README.md` (`phishguard:pause*`). Standalone preview of the paused
state: `popup.html?paused=1`.

Open the printed URLs in a browser. Add `&lang=en` to any of them (popup,
interstitial, banner demo) to preview the English copy — the standalone pages
honour the `?lang=` override; the real extension follows `phishguard.lang`
(the popup's Langue switch). To check the banner’s **✕ behaviour**:
close it then reload — it must REAPPEAR (no dismissal memory; permanent silence
goes through « Approuver ce site » only). `--allowlisted`
(or `ALLOWLISTED=1`) shows the interstitial’s blunter “you approved this, but it’s
now flagged” variant (no trust button).

Visual polish is DONE (2026-07-09): the block interstitial and the caution
banner got their branded restyle (mascots + brand accents, red/amber kept as
the signals), and the popup was judged good as-is (user decision, same day) —
don't restyle it unprompted. Still to do here: final copy and palette
centralization (see Colours note).
