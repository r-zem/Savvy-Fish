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
// Standalone (no runtime): reads a demo state from the query string and an empty
// allowlist, so popup.html can be opened directly to eyeball the layout.

(function () {
  "use strict";

  var COLORS = { ok: "#16a34a", caution: "#f59e0b", block: "#dc2626" };
  var LABELS = {
    ok: "Aucun signe suspect",
    caution: "Signes suspects — prudence",
    block: "Site dangereux",
  };
  var $ = function (id) { return document.getElementById(id); };

  function runtime() {
    if (typeof browser !== "undefined" && browser.runtime) return browser.runtime;
    if (typeof chrome !== "undefined" && chrome.runtime) return chrome.runtime;
    return null;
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
    var level = state.level || "ok";
    $("dot").style.background = COLORS[level] || "#9ca3af";
    $("level").textContent = LABELS[level] || level;
    $("reason").textContent = state.reason || "";
    $("domain").textContent = state.domain || "";
    if (state.allowlisted) $("allowlisted-flag").classList.remove("hidden");

    var t = $("toggle-trust");
    if (!state.domain) { t.classList.add("hidden"); return; }
    t.textContent = state.allowlisted
      ? "Retirer de ma liste de confiance"
      : "Ajouter à ma liste de confiance";
    t.onclick = function () {
      var type = state.allowlisted ? "phishguard:allowlist-remove" : "phishguard:allowlist-add";
      ask({ type: type, domain: state.domain }).then(function () { location.reload(); });
    };
  }

  function renderList(list) {
    var ul = $("allowlist");
    ul.innerHTML = "";
    if (!list || !list.length) { $("allowlist-empty").classList.remove("hidden"); return; }
    list.forEach(function (domain) {
      var li = document.createElement("li");
      var span = document.createElement("span");
      span.textContent = domain;
      var btn = document.createElement("button");
      btn.textContent = "retirer";
      btn.onclick = function () {
        ask({ type: "phishguard:allowlist-remove", domain: domain }).then(function () { location.reload(); });
      };
      li.appendChild(span);
      li.appendChild(btn);
      ul.appendChild(li);
    });
  }

  Promise.all([
    ask({ type: "phishguard:get-state" }),
    ask({ type: "phishguard:allowlist-list" }),
  ]).then(function (r) {
    renderState(r[0] || demoState());
    renderList(r[1] || []);
  });
})();
