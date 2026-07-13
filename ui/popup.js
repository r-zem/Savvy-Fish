// PhishGuard popup logic (Phase 5.3 draft, plain JS, OUTSIDE the TS typecheck).
// Dumb renderer: it asks the background for the active tab's state and the
// allowlist, shows them, and posts allowlist add/remove back. No page content is
// read; nothing hits the network.
//
// Background messages:
//   phishguard:get-state       -> { level, reason, domain, allowlisted }
//   phishguard:allowlist-list  -> string[] (registrable domains)
//   phishguard:allowlist-add   { domain }
//   phishguard:allowlist-remove{ domain }
//   phishguard:allowlist-export -> { format, version, exportedAt, trusted, overrides }
//   phishguard:allowlist-import { data } -> { added } | undefined (not an export file)
//   phishguard:allowlist-clear -> true   (both tiers; inline confirmation here)
//   phishguard:check-url {url} -> { level, domain, reason, detail, engine }
//                                 | { level: "invalid" }   (check-an-address bar)
//   phishguard:pause           -> { until, durationMs }  (suspend ALL protection)
//   phishguard:pause-clear     -> true                   (early resume)
//   phishguard:pause-state     -> { until, durationMs }  (until 0 = not paused)
// Standalone (no runtime): reads a demo state from the query string and an empty
// allowlist, so popup.html can be opened directly to eyeball the layout. The
// check bar has its own demo params (?checklevel=block&checkreason=…).

(function () {
  "use strict";

  var COLORS = { ok: "#16a34a", caution: "#f59e0b", block: "#dc2626" };
  var $ = function (id) { return document.getElementById(id); };

  // --- Language -------------------------------------------------------------
  // All visible copy lives in ui/i18n.js (loaded before this script), in BOTH
  // languages — the French baked into popup.html is only the pre-JS fallback.
  // The switch in the settings view re-renders LIVE: lastState/lastList keep
  // what the background sent so a language change can repaint without asking
  // again. Reasons arrive in French from the background and are translated at
  // display time by PGI18N.reason (the background is not lang-aware).
  var lang = "fr";
  var T = PGI18N.t("fr").popup;
  var lastState = null;
  var lastList = [];
  var listLoaded = false;

  function runtime() {
    if (typeof browser !== "undefined" && browser.runtime) return browser.runtime;
    if (typeof chrome !== "undefined" && chrome.runtime) return chrome.runtime;
    return null;
  }

  // --- Theme ------------------------------------------------------------------
  // The CSS follows prefers-color-scheme on its own (Chrome reads the OS theme,
  // and that already works). Firefox is the problem: for extension pages it
  // derives prefers-color-scheme from its OWN theme, which on Linux/Snap stays
  // light even on a dark desktop. So on Firefox we read the ACTUAL toolbar theme
  // via browser.theme and force it with data-theme (which wins over the media
  // query). Chrome has no browser.theme.getCurrent -> we fall through and the CSS
  // decides. Standalone preview: ?theme=dark|light forces a palette for eyeballing.
  function setTheme(v) {
    if (v === "dark" || v === "light") document.documentElement.setAttribute("data-theme", v);
    else document.documentElement.removeAttribute("data-theme"); // back to the media query
  }

  function parseColor(v) {
    if (Array.isArray(v)) return [v[0], v[1], v[2]];            // theme colors may be [r,g,b]
    if (typeof v !== "string") return null;
    var m = v.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (m) {
      var h = m[1];
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    }
    m = v.trim().match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    return m ? [+m[1], +m[2], +m[3]] : null;
  }

  // "dark" | "light" from a WebExtension theme's surface colour, or null when the
  // theme carries no usable colour (built-in default) -> let the CSS media query decide.
  function themeFlavor(theme) {
    var c = theme && theme.colors;
    if (!c) return null;
    var rgb = parseColor(c.popup || c.toolbar || c.frame || c.ntp_background || c.frame_inactive);
    if (!rgb) return null;
    var luma = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255; // Rec.601
    return luma < 0.5 ? "dark" : "light";
  }

  // Explicit user choice ("light" | "dark" | "auto"), persisted under
  // phishguard.theme in storage.local (localStorage in the standalone preview).
  // Read FIRST: a non-auto choice short-circuits ALL detection — the definitive
  // fix for Firefox setups where neither prefers-color-scheme nor browser.theme
  // reflects the real desktop theme. "auto" = the detection logic below.
  var THEME_KEY = "phishguard.theme";
  var themeChoice = "auto";

  function storageArea() {
    if (typeof browser !== "undefined" && browser.storage && browser.storage.local) return browser.storage.local;
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) return chrome.storage.local;
    return null;
  }

  // Generic persisted preference (popup-only settings): storage.local in the
  // real extension, localStorage in the standalone preview. Unknown stored
  // values collapse to the default.
  function loadPref(key, valid, dflt) {
    return new Promise(function (resolve) {
      var done = function (v) { resolve(valid.indexOf(v) >= 0 ? v : dflt); };
      var area = storageArea();
      if (area) {
        try { area.get(key).then(function (r) { done(r && r[key]); }, function () { done(null); }); return; }
        catch (e) { /* fall through */ }
      }
      try { done(localStorage.getItem(key)); } catch (e) { done(null); }
    });
  }

  function savePref(key, v) {
    var area = storageArea();
    if (area) {
      try { var o = {}; o[key] = v; area.set(o); return; } catch (e) { /* fall through */ }
    }
    try { localStorage.setItem(key, v); } catch (e) { /* ignore */ }
  }

  // Firefox only (for now): the Auto position is REMOVED from the theme switch.
  // In the real Firefox popup Auto always renders light (moz-extension pages
  // derive prefers-color-scheme from the BROWSER theme — see « Known limit » in
  // ui/README.md), so offering it would lie. A stored "auto" is coerced to
  // "light" for DISPLAY only, storage untouched (the choice comes back if Auto
  // is ever fixed). Chrome and the standalone preview keep the 3 positions;
  // preview the Firefox variant with popup.html?browser=firefox.
  var noAutoTheme = new URLSearchParams(location.search).get("browser") === "firefox" ||
    (typeof browser !== "undefined" && !!browser.runtime); // `browser` global = Firefox extension context

  function detectBrowserTheme() {
    try {
      if (typeof browser === "undefined" || !browser.theme || !browser.theme.getCurrent) return;
      browser.theme.getCurrent().then(function (t) {
        var f = themeFlavor(t);
        if (f && themeChoice === "auto") setTheme(f); // null -> leave the media query in charge
      }, function () { /* ignore */ });
    } catch (e) { /* ignore */ }
  }

  function applyThemeChoice(v) {
    themeChoice = v === "dark" || v === "light" ? v : "auto";
    if (themeChoice !== "auto") { setTheme(themeChoice); return; }
    setTheme(null);       // back to the media query…
    detectBrowserTheme(); // …corrected by the real Firefox toolbar theme when readable
  }

  function applyTheme() {
    var forced = new URLSearchParams(location.search).get("theme");
    loadPref(THEME_KEY, noAutoTheme ? ["light", "dark"] : ["light", "dark", "auto"],
             noAutoTheme ? "light" : "auto").then(function (v) {
      segSet("theme-seg", v); // position the settings knob even when ?theme= previews
      if (forced === "dark" || forced === "light") { setTheme(forced); return; } // preview override
      applyThemeChoice(v);
    });
    try {
      if (typeof browser !== "undefined" && browser.theme && browser.theme.onUpdated && browser.theme.onUpdated.addListener) {
        browser.theme.onUpdated.addListener(function (info) {
          if (themeChoice === "auto") setTheme(themeFlavor(info && info.theme));
        });
      }
    } catch (e) { /* ignore */ }
  }

  function ask(msg) {
    return new Promise(function (resolve) {
      var rt = runtime();
      if (rt && rt.sendMessage) {
        try {
          var p = rt.sendMessage(msg);
          if (p && typeof p.then === "function") { p.then(resolve, function () { resolve(null); }); return; }
        } catch (e) { /* fall through */ }
      }
      resolve(null);
    });
  }

  function demoState() {
    var q = new URLSearchParams(location.search);
    return {
      level: q.get("level") || "ok",
      reason: q.get("reason") || "",
      domain: q.get("domain") || "",
      allowlisted: q.get("allowlisted") === "1",
    };
  }

  function renderState(state) {
    lastState = state;
    var level = state.level || "ok";
    $("dot").style.background = COLORS[level] || "#9ca3af";
    $("level").textContent = T.status[level] || level;
    $("reason").textContent = PGI18N.reason(lang, state.reason || "");
    $("domain").textContent = state.domain || "";
    if (state.allowlisted) $("allowlisted-flag").classList.remove("hidden");

    var t = $("toggle-trust");
    if (!state.domain) { t.classList.add("hidden"); return; }
    t.textContent = state.allowlisted ? T.trustRemove : T.trustAdd;
    t.onclick = function () {
      var type = state.allowlisted ? "phishguard:allowlist-remove" : "phishguard:allowlist-add";
      ask({ type: type, domain: state.domain }).then(function () { location.reload(); });
    };
  }

  function renderList(list) {
    lastList = list || [];
    listLoaded = true;
    var ul = $("allowlist");
    ul.innerHTML = "";
    var empty = $("allowlist-empty");
    syncListTools();
    if (!lastList.length) { empty.classList.remove("hidden"); return; }
    empty.classList.add("hidden");
    lastList.forEach(function (domain) {
      var li = document.createElement("li");
      var span = document.createElement("span");
      span.textContent = domain;
      var btn = document.createElement("button");
      btn.textContent = T.remove;
      btn.onclick = function () {
        ask({ type: "phishguard:allowlist-remove", domain: domain }).then(function () { location.reload(); });
      };
      li.appendChild(span);
      li.appendChild(btn);
      ul.appendChild(li);
    });
  }

  // --- Allowlist tools: export (.json) / import / clear -----------------------
  // Export downloads the background's snapshot of BOTH trust tiers (envelope +
  // trusted/overrides). Import merges a previously exported file back — never
  // removes anything (the reinforced tier was confirmed when first created).
  // Clear empties both tiers behind an INLINE confirmation. lastFeedback keeps
  // the last status line so a language switch can repaint it.
  var lastFeedback = null;

  function showFeedback(fb) {
    lastFeedback = fb;
    var el = $("list-feedback");
    if (!fb) { el.classList.add("hidden"); el.textContent = ""; return; }
    var text = T[fb.key] || "";
    if (typeof fb.n === "number") text = text.replace("{n}", String(fb.n));
    el.classList.remove("hidden");
    el.textContent = text;
  }

  // Export/clear make no sense on an empty list; a pending clear confirmation
  // disappears with its subject. Called by every renderList.
  function syncListTools() {
    var isEmpty = !lastList.length;
    $("al-export").disabled = isEmpty;
    $("al-clear").disabled = isEmpty;
    if (isEmpty) $("clear-confirm").classList.add("hidden");
  }

  function refreshList() {
    ask({ type: "phishguard:allowlist-list" }).then(function (r) { renderList(r || []); });
  }

  $("al-export").onclick = function () {
    showFeedback(null);
    ask({ type: "phishguard:allowlist-export" }).then(function (doc) {
      if (!doc) { showFeedback({ key: "listUnavailable" }); return; }
      var a = document.createElement("a");
      var url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2) + "\n"], { type: "application/json" }));
      a.href = url;
      a.download = "savvy-fish-allowlist-" + new Date().toISOString().slice(0, 10) + ".json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    });
  };

  // Import routing. In the REAL toolbar popup the OS file picker steals the
  // focus and the anchored panel CLOSES (Firefox/Linux notably) — the change
  // event then fires into a dead context and "nothing imports". So the popup
  // opens this same page in a full TAB (?import=1), where the picker is safe;
  // only there (and in the standalone preview) does the button drive the file
  // input directly. Same pattern as every extension whose backup restore
  // lives in a tab/options page.
  var importInPage = new URLSearchParams(location.search).get("import") === "1" || !runtime();

  function openImportTab() {
    var url = runtime().getURL("ui/popup.html") + "?import=1";
    var tabsApi = (typeof browser !== "undefined" && browser.tabs) ||
      (typeof chrome !== "undefined" && chrome.tabs) || null;
    var close = function () { window.close(); };
    if (tabsApi && tabsApi.create) {
      try {
        var p = tabsApi.create({ url: url });
        if (p && typeof p.then === "function") { p.then(close, close); return; }
        close();
        return;
      } catch (e) { /* fall through */ }
    }
    try { window.open(url, "_blank"); close(); } catch (e) { /* ignore */ }
  }

  $("al-import").onclick = function () {
    showFeedback(null);
    if (importInPage) { $("al-file").click(); return; }
    openImportTab();
  };
  $("al-file").addEventListener("change", function () {
    var file = this.files && this.files[0];
    this.value = ""; // so picking the SAME file again re-fires change
    if (!file) return;
    file.text().then(function (text) {
      var data;
      try { data = JSON.parse(text); } catch (e) { showFeedback({ key: "importError" }); return; }
      ask({ type: "phishguard:allowlist-import", data: data }).then(function (res) {
        if (res && typeof res.added === "number") { showFeedback({ key: "importDone", n: res.added }); refreshList(); }
        else if (res === null) showFeedback({ key: "listUnavailable" }); // no background (standalone)
        else showFeedback({ key: "importError" }); // background rejected the shape
      });
    }, function () { showFeedback({ key: "importError" }); });
  });

  // Import-tab mode: same page, but a whole tab — centre the column, hint at
  // the next step and put the focus on the button that opens the picker.
  if (new URLSearchParams(location.search).get("import") === "1") {
    document.body.style.margin = "24px auto";
    showFeedback({ key: "importHint" });
    $("al-import").focus();
  }

  $("al-clear").onclick = function () { showFeedback(null); $("clear-confirm").classList.remove("hidden"); };
  $("clear-no").onclick = function () { $("clear-confirm").classList.add("hidden"); };
  $("clear-yes").onclick = function () {
    ask({ type: "phishguard:allowlist-clear" }).then(function (res) {
      $("clear-confirm").classList.add("hidden");
      if (!res) { showFeedback({ key: "listUnavailable" }); return; }
      showFeedback({ key: "clearDone" });
      refreshList();
    });
  };

  // --- Check-an-address bar ---------------------------------------------------
  // The user types an address they are unsure about; the background runs it
  // through the SAME engines as a real navigation (phishguard:check-url — no
  // side effects, nothing leaves the device) and the verdict is rendered as one
  // short coloured line: green nothing-suspicious / amber caution / red danger
  // with the cause (reason + ML percentile when the model is the primary
  // signal). lastCheck keeps the raw response so a language switch repaints it.
  var lastCheck = null;

  function renderCheck(res) {
    lastCheck = res;
    var el = $("check-result");
    el.classList.remove("ok", "caution", "block", "muted");
    if (!res) { el.classList.add("hidden"); el.textContent = ""; return; }
    el.classList.remove("hidden");
    if (res.unavailable) { el.classList.add("muted"); el.textContent = T.checkUnavailable; return; }
    if (res.level === "invalid") { el.classList.add("muted"); el.textContent = T.checkInvalid; return; }
    if (res.level === "ok") { el.classList.add("ok"); el.textContent = T.checkOk; return; }
    var level = res.level === "block" ? "block" : "caution";
    var reason = PGI18N.reason(lang, res.reason || "") || T.status[level];
    var text = (level === "block" ? T.checkBlock : T.checkCaution) + " " + reason;
    // The reason headline for an ML block is generic — the percentile detail is
    // the actual cause, so append it (translated) for the red verdict only.
    if (level === "block" && res.engine === "ml" && res.detail) {
      text += " " + PGI18N.reason(lang, res.detail);
    }
    el.classList.add(level);
    el.textContent = text;
  }

  // Standalone preview: a faked answer carried by the query string
  // (?checklevel=block&checkreason=…&checkdetail=…&checkengine=ml). Rendered at
  // load below (same spirit as demoState) and reused when a manual submit gets
  // no background answer. Real popups have no query string.
  function checkDemoFromQuery() {
    var q = new URLSearchParams(location.search);
    if (!q.get("checklevel")) return null;
    return {
      level: q.get("checklevel"),
      reason: q.get("checkreason") || "",
      detail: q.get("checkdetail") || "",
      engine: q.get("checkengine") || "",
    };
  }

  $("check-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var value = $("check-input").value.trim();
    if (!value) { renderCheck(null); return; }
    ask({ type: "phishguard:check-url", url: value }).then(function (res) {
      renderCheck(res || checkDemoFromQuery() || { unavailable: true });
    });
  });
  var checkDemo = checkDemoFromQuery();
  if (checkDemo) renderCheck(checkDemo);

  // --- Temporary pause --------------------------------------------------------
  // One button: suspend the WHOLE protection (blocklist included) until the
  // background's deadline, resume early with the same button. The duration is
  // PAUSE_DURATION_MS in platform/shared/pause.ts (30 min today) — the popup
  // formats the answer's durationMs (min or h), never hardcoded, so changing
  // the constant changes the label too. State lives background-side (storage
  // phishguard.pauseUntil); this stays a dumb renderer of phishguard:pause /
  // pause-clear / pause-state.
  var lastPause = null; // {until, durationMs} — kept for language repaints

  // "30 min" / "24 h" — both units read the same in fr and en.
  function pauseDurationLabel(ms) {
    return ms >= 36e5 ? Math.round(ms / 36e5) + " h" : Math.round(ms / 6e4) + " min";
  }

  function renderPause(info) {
    lastPause = info;
    var btn = $("pause-btn");
    var status = $("pause-status");
    if (info.until > Date.now()) {
      // Same-day deadline (the norm at 30 min): time alone. Date added only
      // when the pause crosses midnight — or if the constant grows again.
      var d = new Date(info.until);
      var now = new Date();
      var sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() &&
        d.getDate() === now.getDate();
      var locale = lang === "en" ? "en" : "fr";
      var when = sameDay
        ? d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
        : d.toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      status.textContent = (sameDay ? T.pauseStatus : T.pauseStatusOtherDay).replace("{time}", when);
      status.classList.remove("hidden");
      btn.textContent = T.pauseResume;
    } else {
      status.classList.add("hidden");
      status.textContent = "";
      btn.textContent = T.pauseBtn.replace("{d}", pauseDurationLabel(info.durationMs));
    }
  }

  // Standalone preview (no background): ?paused=1 fakes an active pause; the
  // 30 min below is preview-only decor — the real value always comes from the
  // background's durationMs.
  function demoPause() {
    var paused = new URLSearchParams(location.search).get("paused") === "1";
    return { until: paused ? Date.now() + 18e5 : 0, durationMs: 18e5 };
  }

  $("pause-btn").onclick = function () {
    if (!lastPause) return;
    if (lastPause.until > Date.now()) {
      ask({ type: "phishguard:pause-clear" }).then(function (res) {
        renderPause(res ? { until: 0, durationMs: lastPause.durationMs } : lastPause);
      });
    } else {
      ask({ type: "phishguard:pause" }).then(function (res) {
        renderPause(res && typeof res.until === "number" ? res : lastPause);
      });
    }
  };

  // Repaint every localized string (static labels + the two dynamic renders).
  function setSegButton(segId, value, label) {
    var btn = $(segId).querySelector('button[data-value="' + value + '"]');
    if (btn) { btn.title = label; btn.setAttribute("aria-label", label); }
  }
  function applyLang(v) {
    lang = v === "en" ? "en" : "fr";
    T = PGI18N.t(lang).popup;
    document.documentElement.lang = lang;
    var gear = $("open-settings");
    gear.title = T.settings;
    gear.setAttribute("aria-label", T.settings);
    var checkInput = $("check-input");
    checkInput.placeholder = T.checkPlaceholder;
    checkInput.setAttribute("aria-label", T.checkPlaceholder);
    var checkBtn = $("check-btn");
    checkBtn.title = T.checkBtn;
    checkBtn.setAttribute("aria-label", T.checkBtn);
    $("allowlisted-flag").textContent = T.allowlistedFlag;
    $("list-title").textContent = T.listTitle;
    $("allowlist-empty").textContent = T.listEmpty;
    $("al-export").textContent = T.listExport;
    $("al-import").textContent = T.listImport;
    $("al-clear").textContent = T.listClear;
    $("clear-confirm-text").textContent = T.clearConfirmText;
    $("clear-yes").textContent = T.clearConfirmYes;
    $("clear-no").textContent = T.clearConfirmNo;
    $("pause-title").textContent = T.pauseTitle;
    $("settings-title").textContent = T.settings;
    var info = $("protection-info");
    info.title = T.protectionInfo;
    info.setAttribute("aria-label", T.protectionInfoAria);
    $("severity-seg").setAttribute("aria-label", T.protectionAria);
    setSegButton("severity-seg", "low", T.sevLow);
    setSegButton("severity-seg", "medium", T.sevMedium);
    setSegButton("severity-seg", "high", T.sevHigh);
    $("theme-label").textContent = T.theme;
    $("theme-seg").setAttribute("aria-label", T.theme);
    setSegButton("theme-seg", "light", T.themeDay);
    setSegButton("theme-seg", "dark", T.themeNight);
    $("lang-label").textContent = T.language;
    $("lang-seg").setAttribute("aria-label", T.language);
    $("close-settings").textContent = T.back;
    if (lastState) renderState(lastState);
    if (listLoaded) renderList(lastList);
    if (lastCheck) renderCheck(lastCheck);
    if (lastFeedback) showFeedback(lastFeedback);
    if (lastPause) renderPause(lastPause);
  }

  // --- Settings sub-view --------------------------------------------------------
  // Local toggle between #view-main and #view-settings; no background round-trip
  // (the theme is popup-only, so it does not transit through the controller).
  $("open-settings").onclick = function () {
    $("view-main").classList.toggle("hidden");
    $("view-settings").classList.toggle("hidden");
  };
  $("close-settings").onclick = function () {
    $("view-settings").classList.add("hidden");
    $("view-main").classList.remove("hidden");
  };

  // Sliding switches — the knob position IS the state, driven by data-value on
  // the .seg container; each button carries its value in data-value.
  function segSet(id, v) {
    var seg = $(id);
    seg.setAttribute("data-value", v);
    var btns = seg.querySelectorAll("button");
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute("aria-pressed", String(btns[i].getAttribute("data-value") === v));
    }
  }
  function segInit(id, onPick) {
    $(id).addEventListener("click", function (e) {
      var btn = e.target && e.target.closest ? e.target.closest("button") : null;
      if (!btn) return;
      var v = btn.getAttribute("data-value");
      segSet(id, v);
      onPick(v);
    });
  }

  // Protection level (Réduite / Modérée / Renforcée, fish-on-hook icons: more
  // fish caught = lighter filtering). WIRED (2026-07-08): the background
  // watches this key (platform/shared/severity.ts) — high lowers the ML
  // threshold, low caps "ML alone" at the caution banner (never the blocking
  // interstitial). Storage values stay low|medium|high; only the visible
  // labels say Réduite/Modérée/Renforcée.
  var SEVERITY_KEY = "phishguard.severity";
  segInit("severity-seg", function (v) { savePref(SEVERITY_KEY, v); });
  loadPref(SEVERITY_KEY, ["low", "medium", "high"], "medium").then(function (v) { segSet("severity-seg", v); });

  // Theme (Jour / Auto / Nuit): applied live + persisted (read back FIRST by
  // applyTheme()). On Firefox the Auto button is dropped (see noAutoTheme above)
  // and the switch becomes two-position.
  if (noAutoTheme) {
    var themeSeg = $("theme-seg");
    var autoBtn = themeSeg.querySelector('button[data-value="auto"]');
    if (autoBtn) autoBtn.remove();
    themeSeg.classList.add("seg-2");
  }
  segInit("theme-seg", function (v) { savePref(THEME_KEY, v); applyThemeChoice(v); });

  // Language (Français / English): WIRED — applied live via applyLang (all copy
  // comes from the ui/i18n.js dictionaries) and persisted. PGI18N.load reads the
  // same key/fallbacks as loadPref would, plus a ?lang= override for the
  // standalone preview (popup.html?lang=en).
  segInit("lang-seg", function (v) { savePref(PGI18N.LANG_KEY, v); applyLang(v); });
  PGI18N.load().then(function (v) { segSet("lang-seg", v); applyLang(v); });

  applyTheme();

  Promise.all([
    ask({ type: "phishguard:get-state" }),
    ask({ type: "phishguard:allowlist-list" }),
    ask({ type: "phishguard:pause-state" }),
  ]).then(function (r) {
    renderState(r[0] || demoState());
    renderList(r[1] || []);
    renderPause(r[2] && typeof r[2].until === "number" ? r[2] : demoPause());
  });
})();
