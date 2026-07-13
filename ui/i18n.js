// PhishGuard UI localization (plain JS, OUTSIDE the TS typecheck — loaded by the
// three dumb renderers BEFORE their own script: popup.html / warning.html via a
// <script> tag, banner.js via the manifests' content_scripts array, and the
// standalone demos).
//
// SINGLE SOURCE for all user-visible copy, in BOTH languages (STRINGS below).
// French stays baked into the HTML as the pre-JS fallback, but the renderers
// always re-apply the dictionary — edit copy HERE, not in the pages.
//
// Dynamic strings (the reason/detail sentences) are authored in FRENCH by the
// typechecked side (platform/shared/warning.ts reasonText, core engines' detail)
// and arrive already rendered through the query string / runtime messages. They
// form a CLOSED set, so PGI18N.reason() translates them at display time by exact
// match (SENTENCES) or pattern (PATTERNS, for interpolated details). Unknown
// string -> shown as-is (graceful French fallback; a new engine degrades, never
// breaks). test/i18n.test.ts LOCKS reasonText's sentences to this map — if the
// French copy changes there, the test fails instead of EN silently regressing.
//
// Language choice = phishguard.severity-style popup setting: phishguard.lang in
// storage.local ("fr" | "en", default "fr"), written by the popup, read here.
// No background involvement. Standalone previews (no extension runtime): ?lang=
// query override, then localStorage. Nothing here touches the network.

(function () {
  "use strict";

  var STRINGS = {
    fr: {
      popup: {
        settings: "Paramètres",
        status: {
          ok: "Aucun signe suspect",
          caution: "Signes suspects — prudence",
          block: "Site dangereux",
        },
        checkPlaceholder: "Vérifier une adresse…",
        checkBtn: "Vérifier cette adresse",
        checkOk: "Rien de suspect pour cette adresse.",
        checkCaution: "Prudence :",
        checkBlock: "Dangereux :",
        checkInvalid: "Adresse invalide.",
        checkUnavailable: "Vérification impossible ici.",
        allowlistedFlag: "✓ Site approuvé par vous",
        trustAdd: "Ajouter à ma liste de confiance",
        trustRemove: "Retirer de ma liste de confiance",
        listTitle: "Ma liste de confiance",
        listEmpty: "Aucun site approuvé.",
        remove: "retirer",
        listExport: "Exporter",
        listImport: "Importer",
        listClear: "Vider",
        clearConfirmText: "Retirer tous les sites de la liste de confiance ?",
        clearConfirmYes: "Oui, tout retirer",
        clearConfirmNo: "Annuler",
        importDone: "{n} site(s) ajouté(s).",
        importError: "Fichier invalide.",
        importHint: "Choisissez le fichier .json à importer.",
        clearDone: "Liste vidée.",
        listUnavailable: "Indisponible hors extension.",
        pauseTitle: "Pause",
        pauseBtn: "Suspendre la protection ({d})",
        pauseResume: "Reprendre la protection",
        pauseStatus: "Protection suspendue jusqu'à {time}.",
        pauseStatusOtherDay: "Protection suspendue jusqu'au {time}.",
        protectionAria: "Niveau de protection",
        protectionInfoAria: "À propos de la protection",
        protectionInfo:
          "Renforcée : bloque plus de sites d'hameçonnage, mais alerte parfois à tort — un clic suffit pour approuver un site sûr. " +
          "Réduite : ne bloque jamais une page sur le seul avis du modèle, en cas de doute une bannière discrète s'affiche à la place. " +
          "Modérée : l'équilibre recommandé.",
        sevLow: "Réduite",
        sevMedium: "Modérée",
        sevHigh: "Renforcée",
        theme: "Thème",
        themeDay: "Jour",
        themeNight: "Nuit",
        language: "Langue",
        back: "← Retour",
      },
      warning: {
        docTitle: "Avertissement de sécurité — Savvy Fish",
        tag: "Protection anti-hameçonnage",
        kicker: "Navigation bloquée",
        title: "Attention — site probablement dangereux",
        urlLabel: "Adresse bloquée",
        back: "← Revenir en sécurité",
        trust: "Ajouter ce site à ma liste de confiance",
        overrideLead:
          "Ce site figure dans des bases de sites malveillants connus. Vous pouvez " +
          "tout de même l'ajouter à votre liste de confiance et lever le blocage " +
          "durablement — en toute connaissance de cause :",
        ov1: "Je comprends que ce site est signalé comme malveillant.",
        ov2: "J'en assume la responsabilité.",
        overrideBtn: "Forcer la confiance et continuer",
        escapeLead: "Je sais ce que je fais —",
        escapeLink: "continuer quand même",
        confirmText:
          "Ce site pourrait vous voler des informations sensibles. " +
          "Continuer.",
        confirmYes: "Oui, continuer.",
        allowTitle: "Site approuvé, mais désormais signalé comme malveillant",
        allowReasonPrefix:
          "Vous aviez ajouté ce site à votre liste de confiance, mais il est maintenant " +
          "présent dans une base de sites malveillants connus. ",
        defaultReason: "Ce site présente des caractéristiques d'hameçonnage.",
      },
      banner: {
        brand: "Savvy Fish :",
        message: " ce site présente des signes suspects — soyez prudent.",
        approve: "Approuver ce site",
        closeTitle:
          "Fermer — la bannière reviendra au prochain chargement ; " +
          "« Approuver ce site » pour ne plus la voir",
        closeAria: "Fermer",
      },
    },
    en: {
      popup: {
        settings: "Settings",
        status: {
          ok: "No suspicious signs",
          caution: "Suspicious signs — be careful",
          block: "Dangerous site",
        },
        checkPlaceholder: "Check an address…",
        checkBtn: "Check this address",
        checkOk: "Nothing suspicious about this address.",
        checkCaution: "Caution:",
        checkBlock: "Dangerous:",
        checkInvalid: "Invalid address.",
        checkUnavailable: "Check unavailable here.",
        allowlistedFlag: "✓ Site approved by you",
        trustAdd: "Add to my trusted sites",
        trustRemove: "Remove from my trusted sites",
        listTitle: "My trusted sites",
        listEmpty: "No approved sites.",
        remove: "remove",
        listExport: "Export",
        listImport: "Import",
        listClear: "Clear",
        clearConfirmText: "Remove all sites from the trusted list?",
        clearConfirmYes: "Yes, remove all",
        clearConfirmNo: "Cancel",
        importDone: "{n} site(s) added.",
        importError: "Invalid file.",
        importHint: "Pick the .json file to import.",
        clearDone: "List cleared.",
        listUnavailable: "Unavailable outside the extension.",
        pauseTitle: "Pause",
        pauseBtn: "Pause protection ({d})",
        pauseResume: "Resume protection",
        pauseStatus: "Protection paused until {time}.",
        pauseStatusOtherDay: "Protection paused until {time}.",
        protectionAria: "Protection level",
        protectionInfoAria: "About protection",
        protectionInfo:
          "Strict: blocks more phishing sites, but sometimes warns wrongly — one click is enough to approve a safe site. " +
          "Relaxed: never blocks a page on the model's opinion alone; when in doubt, a discreet banner is shown instead. " +
          "Standard: the recommended balance.",
        sevLow: "Relaxed",
        sevMedium: "Standard",
        sevHigh: "Strict",
        theme: "Theme",
        themeDay: "Day",
        themeNight: "Night",
        language: "Language",
        back: "← Back",
      },
      warning: {
        docTitle: "Security warning — Savvy Fish",
        tag: "Anti-phishing protection",
        kicker: "Navigation blocked",
        title: "Warning — this site is probably dangerous",
        urlLabel: "Blocked address",
        back: "← Take me back to safety",
        trust: "Add this site to my trusted sites",
        overrideLead:
          "This site appears in databases of known malicious sites. You can still " +
          "add it to your trusted sites and durably lift the block — in full " +
          "knowledge of the risk:",
        ov1: "I understand this site is reported as malicious.",
        ov2: "I take responsibility for this.",
        overrideBtn: "Force trust and continue",
        escapeLead: "I know what I'm doing —",
        escapeLink: "continue anyway",
        confirmText:
          "This site could steal sensitive data from you." +
          "Continue despite the risk?",
        confirmYes: "Yes, continue.",
        allowTitle: "Site approved, but now reported as malicious",
        allowReasonPrefix:
          "You had added this site to your trusted sites, but it is now " +
          "listed in a database of known malicious sites. ",
        defaultReason: "This site shows characteristics of phishing.",
      },
      banner: {
        brand: "Savvy Fish:",
        message: " this site shows suspicious signs — be careful.",
        approve: "Trust this site",
        closeTitle:
          "Close — the banner will come back on the next page load; " +
          "use “Trust this site” to stop seeing it",
        closeAria: "Close",
      },
    },
  };

  // FR -> EN, exact match. Keys MUST stay byte-identical to the French authored
  // in platform/shared/warning.ts (reasonText) and the engines' static details
  // (core/engines/*, core/cert/score-cert.ts) — test/i18n.test.ts checks the
  // reasonText half against the real function.
  var SENTENCES = {
    // reasonText() headlines (interstitial main line, banner, popup reason)
    "Ce site présente des caractéristiques d'hameçonnage.":
      "This site shows characteristics of phishing.",
    "Ce site figure dans une base de sites d'hameçonnage / malveillants connus.":
      "This site appears in a database of known phishing / malicious sites.",
    "L'adresse imite une marque connue (caractères trompeurs ou faute de frappe).":
      "The address imitates a well-known brand (deceptive characters or a typo).",
    "Une marque connue est utilisée dans le sous-domaine d'un site qui ne lui appartient pas.":
      "A well-known brand is used in the subdomain of a site that does not belong to it.",
    "L'adresse associe une marque connue à un terme typique d'hameçonnage (login, secure…).":
      "The address pairs a well-known brand with a typical phishing term (login, secure…).",
    "Notre analyse automatique juge cette adresse trompeuse.":
      "Our automated analysis considers this address deceptive.",
    "L'adresse de cette page ressemble à celles de pages d'hameçonnage connues.":
      "This page's address resembles those of known phishing pages.",
    "L'adresse masque sa vraie destination : la partie avant « @ » n'est qu'un leurre.":
      "The address hides its real destination: the part before “@” is just a decoy.",
    "Le site est désigné par une adresse IP brute au lieu d'un nom de domaine.":
      "The site is addressed by a raw IP address instead of a domain name.",
    "L'adresse contient une redirection déguisée vers un autre site.":
      "The address contains a disguised redirect to another site.",
    "L'adresse utilise un port de connexion inhabituel.":
      "The address uses an unusual connection port.",
    "La page contient un formulaire de connexion qui envoie le mot de passe vers un autre site.":
      "The page contains a login form that sends the password to another site.",
    "Le titre de la page mentionne une marque connue sans lien avec ce site.":
      "The page title mentions a well-known brand unrelated to this site.",
    "Le certificat de sécurité du site est incohérent ou non fiable.":
      "The site's security certificate is inconsistent or untrustworthy.",
    "Le certificat de sécurité du site présente des anomalies.":
      "The site's security certificate shows anomalies.",
    // engine detail lines (interstitial secondary line)
    "URL confirmée dans les flux connus (confirmation exacte k-anonymity)":
      "URL confirmed in the known feeds (exact k-anonymity match)",
    "URL ou hôte présent dans les flux de phishing/malware connus (PhishTank, OpenPhish, URLhaus)":
      "URL or host present in the known phishing/malware feeds (PhishTank, OpenPhish, URLhaus)",
    "Le modèle estime cette adresse trompeuse":
      "The model considers this address deceptive",
    "L'adresse contient des identifiants avant « @ », une technique qui sert à déguiser la destination réelle":
      "The address contains credentials before “@”, a technique used to disguise the real destination",
    "L'adresse IP du site est écrite sous une forme déguisée":
      "The site's IP address is written in a disguised form",
    "Le site n'a pas de nom de domaine, seulement une adresse IP brute":
      "The site has no domain name, only a raw IP address",
    "Le certificat ne correspond pas au domaine visité":
      "The certificate does not match the visited domain",
    "Chaîne de certification non fiable":
      "Untrusted certificate chain",
    "Certificat émis il y a moins de 24 h":
      "Certificate issued less than 24 hours ago",
    "Certificat émis il y a moins d'une semaine":
      "Certificate issued less than a week ago",
    "Certificat émis il y a moins d'un mois":
      "Certificate issued less than a month ago",
    "Premier certificat du domaine émis il y a moins de 3 jours":
      "The domain's first certificate was issued less than 3 days ago",
    "Certificat DV gratuit (faible seul, s'ajoute à la suspicion)":
      "Free DV certificate (weak on its own, adds to suspicion)",
  };

  // Interpolated detail templates (brand / domain / counts baked in by the
  // engines) — translated by pattern. Order matters only for readability.
  var ML_LEVELS = { "nette": "clear", "forte": "strong", "très forte": "very strong" };
  var PATTERNS = [
    [
      /^Ressemblance avec les hameçonnages connus : (nette|forte|très forte) \(plus marquée que (\d+) % des cas recensés\)$/,
      function (m) {
        return "Resemblance to known phishing: " + ML_LEVELS[m[1]] +
          " (more pronounced than " + m[2] + "% of recorded cases)";
      },
    ],
    [
      /^Le sous-domaine mentionne « (.+) » sur un site établi \((.+)\) — probablement fortuit$/,
      function (m) { return "The subdomain mentions “" + m[1] + "” on an established site (" + m[2] + ") — probably coincidental"; },
    ],
    [
      /^La marque « (.+) » apparaît dans le sous-domaine d'un domaine non lié \((.+)\)$/,
      function (m) { return "The brand “" + m[1] + "” appears in the subdomain of an unrelated domain (" + m[2] + ")"; },
    ],
    [
      /^« (.+) » imite la marque « (.+) » \(substitution visuelle ou faute de frappe\)$/,
      function (m) { return "“" + m[1] + "” imitates the brand “" + m[2] + "” (visual substitution or typo)"; },
    ],
    [
      /^Le domaine combine la marque « (.+) » avec un terme de phishing \(login, secure, prize…\)$/,
      function (m) { return "The domain combines the brand “" + m[1] + "” with a phishing term (login, secure, prize…)"; },
    ],
    [
      /^Le domaine mentionne « (.+) » \(probablement fortuit\)$/,
      function (m) { return "The domain mentions “" + m[1] + "” (probably coincidental)"; },
    ],
    [
      /^« (.+) » accole la marque « (.+) » au terme « (.+) »$/,
      function (m) { return "“" + m[1] + "” sticks the brand “" + m[2] + "” to the term “" + m[3] + "”"; },
    ],
    [
      /^L'adresse affiche « (.+) » avant l'arobase mais mène réellement vers (.+)$/,
      function (m) { return "The address shows “" + m[1] + "” before the “@” sign but actually leads to " + m[2]; },
    ],
    [
      /^L'adresse embarque une redirection vers (.+)$/,
      function (m) { return "The address embeds a redirect to " + m[1]; },
    ],
    [
      /^Port de connexion inhabituel \((\d+)\)$/,
      function (m) { return "Unusual connection port (" + m[1] + ")"; },
    ],
    [
      /^Un formulaire de mot de passe envoie les identifiants vers (.+)$/,
      function (m) { return "A password form sends the credentials to " + m[1]; },
    ],
    [
      /^Le titre de la page mentionne « (.+) » alors que le site n'est pas lié à cette marque$/,
      function (m) { return "The page title mentions “" + m[1] + "” while the site is not related to that brand"; },
    ],
    [
      /^Certificat partagé avec (\d+) autres domaines$/,
      function (m) { return "Certificate shared with " + m[1] + " other domains"; },
    ],
    [
      /^Certificat couvrant (\d+) domaines \(SAN\)$/,
      function (m) { return "Certificate covering " + m[1] + " domains (SAN)"; },
    ],
  ];

  /** Dictionary for a language (unknown value -> French). */
  function t(lang) {
    return STRINGS[lang] || STRINGS.fr;
  }

  /** Translate a background-rendered French sentence; unknown -> unchanged. */
  function reason(lang, text) {
    if (lang !== "en" || !text) return text || "";
    if (Object.prototype.hasOwnProperty.call(SENTENCES, text)) return SENTENCES[text];
    for (var i = 0; i < PATTERNS.length; i++) {
      var m = text.match(PATTERNS[i][0]);
      if (m) return PATTERNS[i][1](m);
    }
    return text;
  }

  // --- Stored choice ------------------------------------------------------------
  var LANG_KEY = "phishguard.lang";

  function hasRuntime() {
    if (typeof browser !== "undefined" && browser.runtime && browser.runtime.id) return true;
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id) return true;
    return false;
  }

  function storageArea() {
    if (typeof browser !== "undefined" && browser.storage && browser.storage.local) return browser.storage.local;
    if (typeof chrome !== "undefined" && chrome.storage && chrome.storage.local) return chrome.storage.local;
    return null;
  }

  /**
   * Resolve the current language ("fr" | "en", default "fr"). Real extension:
   * storage.local only. Standalone previews (no runtime): ?lang= override first
   * (NOT honoured in content scripts — location there is the HOST page), then
   * localStorage (same fallback popup.js uses to save).
   */
  function load() {
    return new Promise(function (resolve) {
      var done = function (v) { resolve(v === "en" || v === "fr" ? v : "fr"); };
      if (!hasRuntime()) {
        try {
          var forced = new URLSearchParams(location.search).get("lang");
          if (forced === "en" || forced === "fr") { done(forced); return; }
        } catch (e) { /* ignore */ }
      }
      var area = storageArea();
      if (area) {
        try { area.get(LANG_KEY).then(function (r) { done(r && r[LANG_KEY]); }, function () { done(null); }); return; }
        catch (e) { /* fall through */ }
      }
      try { done(localStorage.getItem(LANG_KEY)); } catch (e) { done(null); }
    });
  }

  // globalThis: window in pages, the content-script global in banner.js, and the
  // Node global when test/i18n.test.ts imports this file.
  globalThis.PGI18N = { STRINGS: STRINGS, t: t, reason: reason, load: load, LANG_KEY: LANG_KEY };
})();
