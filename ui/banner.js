// PhishGuard caution banner — content script (Phase 5.3 draft, plain JS, OUTSIDE
// the TS typecheck).
//
// PRIVACY (critical): this script ONLY writes a banner into the DOM and
// reads/writes its own sessionStorage dismissal key. It NEVER reads page content
// — no document text, no inputs, no forms, no scraping. That is what lets us ask
// the stores for minimal host permissions and keep the "no browsing data leaves
// the machine" promise. Nothing here touches the network.
//
// It asks the background for the tab's state and, on `caution` ONLY, injects a
// dismissible top banner unless it was already dismissed for this domain this
// session. Standalone (no extension runtime) it reads level/reason/domain from
// the query string, so the banner can be eyeballed via ui/banner-demo.html.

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

  // Session memory, keyed by domain (per-origin sessionStorage — a draft choice;
  // the background could hold this in a per-tab in-memory set to also span
  // subdomains). Once set, the banner does not reappear for this domain.
  function dismissKey(domain) { return "phishguard.banner.dismissed." + domain; }
  function isDismissed(domain) {
    try { return sessionStorage.getItem(dismissKey(domain)) === "1"; } catch (e) { return false; }
  }
  function remember(domain) {
    try { sessionStorage.setItem(dismissKey(domain), "1"); } catch (e) { /* ignore */ }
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
    if (isDismissed(state.domain)) return;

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
      remember(state.domain);
      bar.remove();
    });

    var close = document.createElement("button");
    close.textContent = "✕";
    close.title = "Fermer (ne plus afficher pour ce site pendant la session)";
    styleButton(close);
    close.addEventListener("click", function () {
      remember(state.domain); // always dismissible + session memory
      bar.remove();
    });

    bar.appendChild(msg);
    bar.appendChild(approve);
    bar.appendChild(close);
    (document.body || document.documentElement).appendChild(bar);
  }

  getState(build);
})();
