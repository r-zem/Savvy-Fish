// PhishGuard interstitial logic (Phase 5.2 draft). Plain browser JS — this file
// is intentionally OUTSIDE the TS typecheck (it is a dumb renderer). All the
// decision logic (which signal, plain-language reason) already happened in the
// background via platform/shared/warning.ts; here we only read query params and
// wire the buttons. Nothing is read from the page or sent to the network.
//
// Query params (see platform/shared/warning.ts WarningParams):
//   url, domain, reason, detail, engine, allowlisted (0/1), blocklisted (0/1)
//
// Buttons post messages back to the background, which owns the single
// UserAllowlist instance and the navigation:
//   { type: "phishguard:back" }                             -> leave for safety
//   { type: "phishguard:proceed", url }                     -> allow this nav once (session bypass)
//   { type: "phishguard:allowlist-add", domain, url }       -> ordinary trust (suspicion) then proceed
//   { type: "phishguard:allowlist-override-add", domain, url } -> REINFORCED trust past a
//        blocklist match (behind two checkboxes) then proceed
// If no extension runtime is present (opening the file standalone for a visual
// check), each action falls back to a local best-effort so the page is testable.

(function () {
  "use strict";

  var q = new URLSearchParams(location.search);
  var url = q.get("url") || "";
  var domain = q.get("domain") || "";
  var reason = q.get("reason") || "Ce site présente des caractéristiques d'hameçonnage.";
  var detail = q.get("detail") || "";
  var allowlisted = q.get("allowlisted") === "1";
  var blocklisted = q.get("blocklisted") === "1";

  var $ = function (id) { return document.getElementById(id); };

  // Localized rendering (async: the language is read from storage). Every
  // visible string is re-applied from the ui/i18n.js dictionaries — the French
  // baked into warning.html is only the pre-JS fallback. reason/detail are
  // authored in FRENCH by the background (warning.ts reasonText, engine details)
  // and translated at display time by PGI18N.reason (unknown sentence -> as-is).
  // If i18n.js is somehow missing, the page degrades to its baked French.
  function render(lang) {
    var hasI18n = typeof PGI18N !== "undefined";
    var tr = function (s) { return hasI18n ? PGI18N.reason(lang, s) : s; };
    if (hasI18n) {
      var T = PGI18N.t(lang).warning;
      document.documentElement.lang = lang;
      document.title = T.docTitle;
      $("brand-tag").textContent = T.tag;
      $("kicker").textContent = T.kicker;
      $("title").textContent = T.title;
      $("url-label").textContent = T.urlLabel;
      $("back").textContent = T.back;
      $("trust").textContent = T.trust;
      $("override-lead").textContent = T.overrideLead;
      $("ov1-text").textContent = T.ov1;
      $("ov2-text").textContent = T.ov2;
      $("override-btn").textContent = T.overrideBtn;
      $("escape-lead").textContent = T.escapeLead;
      $("continue").textContent = T.escapeLink;
      $("confirm-text").textContent = T.confirmText;
      $("continue2").textContent = T.confirmYes;
      if (allowlisted) {
        // Special case: the user had vouched for this domain (ordinary trust),
        // but a certainty engine (blocklist) flagged it anyway — ordinary trust
        // never silences the blocklist. Blunter message; the reinforced override
        // below is the only durable way through (blocklisted is true here).
        $("title").textContent = T.allowTitle;
      }
    }
    // textContent everywhere: the blocked URL and reason are untrusted strings
    // and must never be interpreted as HTML or become a clickable link.
    $("reason").textContent = allowlisted && hasI18n
      ? PGI18N.t(lang).warning.allowReasonPrefix + tr(reason)
      : tr(reason);
    $("detail").textContent = tr(detail);
    $("url").textContent = url;
  }
  (typeof PGI18N !== "undefined" ? PGI18N.load() : Promise.resolve("fr")).then(render);

  var runtime =
    (typeof browser !== "undefined" && browser.runtime) ? browser.runtime :
    (typeof chrome !== "undefined" && chrome.runtime) ? chrome.runtime : null;

  function send(msg, fallback) {
    if (runtime && runtime.sendMessage) {
      try { runtime.sendMessage(msg); return; } catch (e) { /* fall through */ }
    }
    if (fallback) fallback();
  }

  // PRIMARY: return to safety.
  $("back").addEventListener("click", function () {
    send({ type: "phishguard:back" }, function () {
      if (history.length > 1) history.back();
      else location.replace("about:blank");
    });
  });

  // Add to trust list (allowlist by registrable domain), then proceed.
  $("trust").addEventListener("click", function () {
    send({ type: "phishguard:allowlist-add", domain: domain, url: url },
         function () { if (url) location.replace(url); });
  });

  // ESCAPE HATCH — two-step friction. First click only reveals a confirmation;
  // only the second, small button actually proceeds.
  $("continue").addEventListener("click", function () {
    $("confirm").classList.add("show");
  });
  $("continue2").addEventListener("click", function () {
    send({ type: "phishguard:proceed", url: url },
         function () { if (url) location.replace(url); });
  });

  // REINFORCED OVERRIDE — durably silence a blocklist (certainty) match. Shown
  // only when the block came from the blocklist: the ordinary trust button above
  // can't silence a certainty engine, so we hide it and reveal two checkboxes.
  // The "force trust" button stays disabled until BOTH are ticked.
  if (blocklisted) {
    $("trust").classList.add("hidden");
    $("override").classList.remove("hidden");
    var ov1 = $("ov1"), ov2 = $("ov2"), ovBtn = $("override-btn");
    var syncOverride = function () { ovBtn.disabled = !(ov1.checked && ov2.checked); };
    ov1.addEventListener("change", syncOverride);
    ov2.addEventListener("change", syncOverride);
    ovBtn.addEventListener("click", function () {
      if (ovBtn.disabled) return;
      send({ type: "phishguard:allowlist-override-add", domain: domain, url: url },
           function () { if (url) location.replace(url); });
    });
  }
})();
