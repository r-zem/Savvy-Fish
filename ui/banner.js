// PhishGuard caution banner — content script (Phase 5.3 draft, plain JS, OUTSIDE
// the TS typecheck).
//
// PRIVACY (critical): this script ONLY writes a banner into the DOM. It NEVER
// reads page content — no document text, no inputs, no forms, no scraping — and
// it stores nothing. That is what lets us ask the stores for minimal host
// permissions and keep the "no browsing data leaves the machine" promise.
// Nothing here touches the network.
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

  function styleButton(b) {
    b.style.cssText =
      "background:transparent;border:1px solid rgba(0,0,0,.4);border-radius:6px;" +
      "padding:4px 10px;cursor:pointer;color:inherit;font:inherit;white-space:nowrap;";
  }

  function build(state) {
    if (!state || state.level !== "caution") return; // banner is for caution only

    var bar = document.createElement("div");
    bar.id = "phishguard-caution-banner";
    bar.setAttribute("role", "alert");
    bar.style.cssText = [
      "position:fixed", "top:0", "left:0", "right:0", "z-index:2147483647",
      "background:#f59e0b", "color:#1f2937", "font:14px/1.4 system-ui,sans-serif",
      "padding:10px 14px", "box-shadow:0 1px 4px rgba(0,0,0,.3)",
      "display:flex", "align-items:center", "gap:12px",
    ].join(";");

    var msg = document.createElement("span");
    msg.style.flex = "1";
    msg.textContent = "⚠️ Ce site présente des signes suspects — soyez prudent." +
      (state.reason ? " " + state.reason : "");

    var approve = document.createElement("button");
    approve.textContent = "Approuver ce site";
    styleButton(approve);
    approve.addEventListener("click", function () {
      send({ type: "phishguard:allowlist-add", domain: state.domain });
      bar.remove(); // au prochain chargement : domaine allowlisté -> verdict ok, plus de bannière
    });

    var close = document.createElement("button");
    close.textContent = "✕";
    close.title = "Fermer — la bannière reviendra au prochain chargement ; « Approuver ce site » pour ne plus la voir";
    styleButton(close);
    close.addEventListener("click", function () {
      bar.remove(); // cet affichage seulement : pas de mémoire, volontaire
    });

    bar.appendChild(msg);
    bar.appendChild(approve);
    bar.appendChild(close);
    (document.body || document.documentElement).appendChild(bar);
  }

  getState(build);
})();
