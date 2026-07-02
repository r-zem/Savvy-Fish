// PhishGuard interstitial logic (Phase 5.2 draft). Plain browser JS — this file
// is intentionally OUTSIDE the TS typecheck (it is a dumb renderer). All the
// decision logic (which signal, plain-language reason) already happened in the
// background via platform/shared/warning.ts; here we only read query params and
// wire the buttons. Nothing is read from the page or sent to the network.
//
// Query params (see platform/shared/warning.ts WarningParams):
//   url, domain, reason, detail, engine, allowlisted (0/1)
//
// Buttons post messages back to the background, which owns the single
// UserAllowlist instance and the navigation:
//   { type: "phishguard:back" }                       -> leave for safety
//   { type: "phishguard:proceed", url }               -> allow this nav once (session bypass)
//   { type: "phishguard:allowlist-add", domain, url } -> allowlist.add(domain) then proceed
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

  var $ = function (id) { return document.getElementById(id); };

  // textContent everywhere: the blocked URL and reason are untrusted strings and
  // must never be interpreted as HTML or become a clickable link.
  $("reason").textContent = reason;
  $("detail").textContent = detail;
  $("url").textContent = url;

  if (allowlisted) {
    // Special case: the user had vouched for this domain, but a certainty engine
    // (blocklist) flagged it anyway. Different, blunter message — and we do NOT
    // offer trivial re-allowlisting of a now-confirmed threat.
    $("title").textContent = "⚠️ Site approuvé, mais désormais signalé comme malveillant";
    $("reason").textContent =
      "Vous aviez ajouté ce site à votre liste de confiance, mais il est maintenant " +
      "présent dans une base de sites malveillants connus. " + reason;
    $("trust").classList.add("hidden"); // no easy re-trust of a confirmed threat
  }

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
})();
