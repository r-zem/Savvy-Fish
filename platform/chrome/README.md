# platform/chrome

MV3 glue. Imports everything from `core/` and adds zero detection logic.
**The shared wiring — controller, message contract, state ownership, build,
"how to add a feature" — is documented in [`../README.md`](../README.md). Read
that first.** This file only covers what is Chrome-specific.

- **Entry**: `background.ts` — the service worker, bundled by `tools/build-ext.ts`
  into `dist/chrome/background.js`. Thin by design: init + adapters + one listener.
- **Navigation hook**: `webNavigation.onCommitted` (main frame) → shared
  controller → `tabs.update` to the warning page on a `block` verdict. MV3 has
  no blocking webRequest, so this is Chrome's ceiling: the phishing page may
  **flash briefly** before the redirect, and it stays in tab history — which is
  why the controller carries the back-suppression logic (see `../README.md`).
- **Certificate**: none. `buildEngines` defaults to `NullCertSource` and the
  (gated) cert engine stays silent. Reading a cert on Chrome would require a
  CT-log query (crt.sh) — an external request, excluded by the "zéro requête
  externe, JAMAIS" decision (CLAUDE.md). `core/cert/ct-source.ts` remains as a
  tested parser should that decision ever be revisited; it would have to stay
  gated behind suspicion.
- **ML**: pure-TS `CnnModel` over the packaged artifacts (`../README.md`,
  "Packaged data").
- **Blocklist**: k-anonymity with **local** exact confirmation (`binaryKanonDeps`
  over the packaged `data/kanon/kanon.bin` — sorted 8-byte truncated hashes,
  searched in place) — the production default. Rationale: a blocklist hit is
  deliberately hard to silence (the ordinary allowlist never exempts it; only
  the reinforced override does — trust hierarchy in `core/kanon/README.md`),
  so its FP rate must be ~0; the Bloom's ~0.2 % FP would be recurring
  user-facing friction. The Bloom artifact stays bench/dev only. Feed freshness
  via static hosting is the remaining Phase 6 task (the compact binary format
  is done).
