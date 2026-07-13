// PhishGuard caution banner + on-demand DOM probe — content script (plain JS,
// OUTSIDE the TS typecheck).
//
// PRIVACY (critical): by default this script ONLY writes a banner into the DOM
// and stores nothing. It reads page content in EXACTLY ONE case: when the
// background asks for it (TabState.wantDomFacts — the verdict already cleared
// the privacy gate, i.e. the address alone looked suspicious). Then it collects
// TWO structural facts (where the password forms post, the page title — see
// collectDomFacts) and sends them to OUR OWN background, which is local code on
// this machine. Ordinary browsing is never probed, nothing is stored, and
// nothing here touches the network — the "no browsing data leaves the machine"
// promise is intact. Interpretation of the facts lives in typechecked, tested
// core code (core/engines/dom-signals.ts), never here.
//
// It asks the background for the tab's state and, on `caution` ONLY, injects a
// dismissible top banner. DELIBERATE UX (décision utilisateur, 2026-07-04) : the
// ✕ removes the banner for the CURRENT page view only — it comes back on every
// load. The one way to silence it for good is « Approuver ce site » (user
// allowlist) ; a merely-closed warning must never stay silently gone.
// Standalone (no extension runtime) it reads level/reason/domain from the query
// string, so the banner can be eyeballed via ui/banner-demo.html.

(function () {
  "use strict";

  function runtime() {
    if (typeof browser !== "undefined" && browser.runtime) return browser.runtime;
    if (typeof chrome !== "undefined" && chrome.runtime) return chrome.runtime;
    return null;
  }

  function getState(cb) {
    var rt = runtime();
    if (rt && rt.sendMessage) {
      try {
        var p = rt.sendMessage({ type: "phishguard:get-state" });
        if (p && typeof p.then === "function") { p.then(cb, function () { cb(null); }); return; }
      } catch (e) { /* fall through to query-string demo */ }
    }
    var q = new URLSearchParams(location.search);
    if (!q.get("level")) { cb(null); return; }
    cb({
      level: q.get("level"),
      reason: q.get("reason") || "",
      domain: q.get("domain") || "",
      allowlisted: q.get("allowlisted") === "1",
    });
  }

  function send(msg) {
    var rt = runtime();
    if (rt && rt.sendMessage) { try { rt.sendMessage(msg); } catch (e) { /* ignore */ } }
  }

  // Fire-and-wait variant of send() (no query-string demo fallback: only real
  // runtime answers). cb(null) on any failure — the probe must never break.
  function request(msg, cb) {
    var rt = runtime();
    if (rt && rt.sendMessage) {
      try {
        var p = rt.sendMessage(msg);
        if (p && typeof p.then === "function") { p.then(cb, function () { cb(null); }); return; }
      } catch (e) { /* fall through */ }
    }
    cb(null);
  }

  // The DOM probe (suggestion #1) — the ONLY page-content read in the whole
  // extension, executed solely when the background set wantDomFacts (address
  // already suspicious). Two structural facts:
  //   - for each <form> holding a password field, the absolute URL its `action`
  //     posts to (a kit on a compromised site posts credentials to the
  //     attacker's collector — another registrable);
  //   - document.title (a page claiming a brand the domain does not carry).
  // getAttribute("action"), never form.action: an <input name="action"> would
  // shadow the property (DOM clobbering — the page is adversarial territory).
  // No action attribute = the form posts to the page itself: not suspicious.
  function collectDomFacts() {
    var actions = [];
    var forms = document.querySelectorAll("form");
    for (var i = 0; i < forms.length && actions.length < 8; i++) {
      var form = forms[i];
      if (!form.querySelector('input[type="password" i]')) continue;
      var attr = form.getAttribute("action");
      if (!attr) continue;
      try {
        var u = new URL(attr, location.href);
        if (u.protocol === "http:" || u.protocol === "https:") actions.push(u.href);
      } catch (e) { /* attribut non-URL : rien à relever */ }
    }
    return {
      title: String(document.title || "").slice(0, 300),
      passwordFormActions: actions,
    };
  }

  // Mascot: runtime-safe URL in the real extension (ui/assets/png/* is in
  // web_accessible_resources on both platforms); relative fallback for the
  // standalone demo (banner-demo.html lives in ui/, next to assets/).
  function mascotUrl() {
    var rt = runtime();
    if (rt && rt.getURL) {
      try { return rt.getURL("ui/assets/png/fish_wondering.png"); } catch (e) { /* fall through */ }
    }
    return "assets/png/fish_wondering.png";
  }

  // Pill buttons, brand ink on the amber field. Hover via JS listeners: inline
  // styles only — this script must not inject a <style> into the host page.
  function styleButton(b, hoverBg) {
    b.style.cssText =
      "background:transparent;border:1px solid rgba(18,35,46,.55);border-radius:999px;" +
      "padding:5px 14px;cursor:pointer;color:inherit;font:inherit;font-weight:600;" +
      "white-space:nowrap;flex:none;";
    b.addEventListener("mouseenter", function () { b.style.background = hoverBg; });
    b.addEventListener("mouseleave", function () { b.style.background = "transparent"; });
  }

  function build(state, lang) {
    if (!state || state.level !== "caution") return; // banner is for caution only

    // Copy comes from the ui/i18n.js dictionaries (loaded before this script by
    // the manifests' content_scripts / the demo page). The inline object is a
    // FAIL-SAFE only — a warning surface must survive a packaging mistake — and
    // mirrors STRINGS.fr.banner; edit wording THERE. state.reason arrives in
    // French from the background; PGI18N.reason translates it at display time.
    var hasI18n = typeof PGI18N !== "undefined";
    var T = hasI18n ? PGI18N.t(lang).banner : {
      brand: "Savvy Fish :",
      message: " ce site présente des signes suspects — soyez prudent.",
      approve: "Approuver ce site",
      closeTitle: "Fermer — la bannière reviendra au prochain chargement ; « Approuver ce site » pour ne plus la voir",
      closeAria: "Fermer",
    };
    var tr = function (s) { return hasI18n ? PGI18N.reason(lang, s) : s; };

    var bar = document.createElement("div");
    bar.id = "phishguard-caution-banner";
    bar.setAttribute("role", "alert");
    // Amber IS the caution signal (cf. ui/README.md) — keep in sync with the
    // orange of popup.js COLORS / surface.ts BADGES. Vertical gradient (top
    // light → bottom deep), same treatment as the interstitial's red field but
    // kept within the amber family. Text = brand ink #12232e (the mascot's
    // outline colour).
    bar.style.cssText = [
      "position:fixed", "top:0", "left:0", "right:0", "z-index:2147483647",
      "background:linear-gradient(180deg,#fbbf24 0%,#f59e0b 55%,#e08b09 100%)",
      "color:#12232e",
      "font:14px/1.4 system-ui,-apple-system,'Segoe UI',sans-serif",
      "padding:8px 14px", "box-sizing:border-box", "text-align:left",
      "border-bottom:1px solid rgba(18,35,46,.25)",
      "box-shadow:0 2px 10px rgba(20,8,24,.25)",
      "display:flex", "align-items:center", "gap:12px", "flex-wrap:wrap",
    ].join(";");

    // The wondering fish replaces the old ⚠️ emoji (decorative). Grouped with
    // the message so the pair never splits when the buttons wrap below on
    // narrow viewports.
    var lead = document.createElement("span");
    lead.style.cssText = "display:flex;align-items:center;gap:12px;flex:1 1 auto;min-width:220px;";

    var fish = document.createElement("img");
    fish.src = mascotUrl();
    fish.alt = "";
    fish.setAttribute("aria-hidden", "true");
    fish.style.cssText = "height:34px;width:auto;flex:none;display:block;pointer-events:none;";

    var msg = document.createElement("span");
    msg.style.cssText = "flex:1 1 auto;min-width:0;";
    var brand = document.createElement("strong");
    brand.textContent = T.brand;
    brand.style.fontWeight = "700";
    msg.appendChild(brand);
    msg.appendChild(document.createTextNode(
      T.message + (state.reason ? " " + tr(state.reason) : "")));

    var approve = document.createElement("button");
    approve.textContent = T.approve;
    styleButton(approve, "rgba(255,255,255,.35)");
    approve.addEventListener("click", function () {
      send({ type: "phishguard:allowlist-add", domain: state.domain });
      bar.remove(); // au prochain chargement : domaine allowlisté -> verdict ok, plus de bannière
    });

    var close = document.createElement("button");
    close.textContent = "✕";
    close.title = T.closeTitle;
    close.setAttribute("aria-label", T.closeAria);
    styleButton(close, "rgba(18,35,46,.12)");
    close.style.border = "none";
    close.style.padding = "5px 9px";
    close.style.fontWeight = "700";
    close.addEventListener("click", function () {
      bar.remove(); // cet affichage seulement : pas de mémoire, volontaire
    });

    lead.appendChild(fish);
    lead.appendChild(msg);
    bar.appendChild(lead);
    bar.appendChild(approve);
    bar.appendChild(close);
    (document.body || document.documentElement).appendChild(bar);
  }

  // Resolve the language first (storage read), then ask for the tab's state.
  // When the background wants the DOM facts (address already suspicious), send
  // them and render the FINAL state from the response: the corroboration may
  // have promoted ok -> caution (banner appears) or caution -> block (the
  // background is already redirecting this tab to the interstitial — build()
  // then renders nothing, banner is for caution only).
  (typeof PGI18N !== "undefined" ? PGI18N.load() : Promise.resolve("fr")).then(function (lang) {
    getState(function (state) {
      if (state && state.wantDomFacts) {
        request(
          { type: "phishguard:dom-facts", url: location.href, facts: collectDomFacts() },
          function (fresh) { build(fresh || state, lang); }
        );
        return;
      }
      build(state, lang);
    });
  });
})();
