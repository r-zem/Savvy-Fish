import { describe, it, expect, beforeAll } from "vitest";
import { reasonText } from "../platform/shared/warning.js";
import type { Signal } from "../core/types.js";

// ui/i18n.js is plain browser JS outside the typecheck; import it dynamically
// (side effect: it attaches PGI18N to globalThis) so the tests run against the
// exact file the extension ships.
interface I18nDict {
  [k: string]: string | I18nDict;
}
interface PGI18N {
  STRINGS: { fr: I18nDict; en: I18nDict };
  t(lang: string): I18nDict;
  reason(lang: string, text: string): string;
  load(): Promise<string>;
  LANG_KEY: string;
}
let i18n: PGI18N;

beforeAll(async () => {
  await import(/* @vite-ignore */ new URL("../ui/i18n.js", import.meta.url).href);
  i18n = (globalThis as unknown as Record<string, unknown>).PGI18N as PGI18N;
});

function sig(kind: string, engine: string, detail = ""): Signal {
  return { engine, kind, severity: 0.8, weight: 0.9, detail };
}

// A translation must exist AND read as English (no leftover French diacritics
// or « guillemets »).
function expectEnglish(fr: string): void {
  const en = i18n.reason("en", fr);
  expect(en, `pas de traduction EN pour : ${fr}`).not.toBe(fr);
  expect(en).not.toMatch(/[éèêàçîï«»]/);
}

describe("ui/i18n.js — UI localization", () => {
  it("translates EVERY reasonText() headline (locks the closed set to the map)", () => {
    // The kinds reasonText maps explicitly + its two fallbacks. If a sentence
    // changes in platform/shared/warning.ts without updating ui/i18n.js, the
    // English UI would silently fall back to French — this test fails instead.
    const kinds = [
      ["blocklist.feed_match", "blocklist"],
      ["lookalike.homoglyph", "lookalike"],
      ["lookalike.typosquat", "lookalike"],
      ["lookalike.subdomain_brand", "lookalike"],
      ["lookalike.combosquat", "lookalike"],
      ["ml.lookalike", "ml-lookalike"],
      ["ml.url", "ml-url-lookalike"],
      ["lure.userinfo", "url-lure"],
      ["lure.ip_host", "url-lure"],
      ["lure.redirect", "url-lure"],
      ["lure.port", "url-lure"],
      ["dom.password_form_foreign", "dom-signals"],
      ["dom.brand_title", "dom-signals"],
      ["cert.domain_mismatch", "cert"],
      ["cert.untrusted_issuer", "cert"],
      ["cert.unmapped_kind", "cert"], // the engine-level cert fallback line
    ] as const;
    for (const [kind, engine] of kinds) expectEnglish(reasonText(sig(kind, engine)));
    expectEnglish(reasonText(undefined)); // the generic fallback headline
  });

  it("translates the static engine detail lines (copies of the authored French)", () => {
    // Copied from core/engines/* and core/cert/score-cert.ts. Drift here only
    // degrades EN to French (graceful), but keep them in sync when editing.
    const details = [
      "URL confirmée dans les flux connus (confirmation exacte k-anonymity)",
      "URL ou hôte présent dans les flux de phishing/malware connus (PhishTank, OpenPhish, URLhaus)",
      "Le modèle estime cette adresse trompeuse",
      "L'adresse contient des identifiants avant « @ », une technique qui sert à déguiser la destination réelle",
      "L'adresse IP du site est écrite sous une forme déguisée",
      "Le site n'a pas de nom de domaine, seulement une adresse IP brute",
      "Le certificat ne correspond pas au domaine visité",
      "Chaîne de certification non fiable",
      "Certificat émis il y a moins de 24 h",
      "Certificat émis il y a moins d'une semaine",
      "Certificat émis il y a moins d'un mois",
      "Premier certificat du domaine émis il y a moins de 3 jours",
      "Certificat DV gratuit (faible seul, s'ajoute à la suspicion)",
    ];
    for (const d of details) expectEnglish(d);
  });

  it("translates the interpolated detail templates by pattern", () => {
    expect(
      i18n.reason(
        "en",
        "Ressemblance avec les hameçonnages connus : très forte (plus marquée que 93 % des cas recensés)"
      )
    ).toBe("Resemblance to known phishing: very strong (more pronounced than 93% of recorded cases)");
    expect(
      i18n.reason("en", "La marque « apple » apparaît dans le sous-domaine d'un domaine non lié (evil.com)")
    ).toContain("“apple”");
    expect(
      i18n.reason("en", "« paypa1 » imite la marque « paypal » (substitution visuelle ou faute de frappe)")
    ).toBe("“paypa1” imitates the brand “paypal” (visual substitution or typo)");
    expect(i18n.reason("en", "Certificat partagé avec 12 autres domaines")).toBe(
      "Certificate shared with 12 other domains"
    );
    expect(
      i18n.reason("en", "L'adresse affiche « google.com » avant l'arobase mais mène réellement vers evil.tld")
    ).toBe("The address shows “google.com” before the “@” sign but actually leads to evil.tld");
    expect(i18n.reason("en", "L'adresse embarque une redirection vers paypal.com")).toBe(
      "The address embeds a redirect to paypal.com"
    );
    expect(i18n.reason("en", "Port de connexion inhabituel (8081)")).toBe("Unusual connection port (8081)");
    expect(
      i18n.reason("en", "Un formulaire de mot de passe envoie les identifiants vers evil-collect.top")
    ).toBe("A password form sends the credentials to evil-collect.top");
    expect(
      i18n.reason("en", "Le titre de la page mentionne « paypal » alors que le site n'est pas lié à cette marque")
    ).toBe("The page title mentions “paypal” while the site is not related to that brand");
  });

  it("passes unknown sentences through unchanged, and never touches French mode", () => {
    expect(i18n.reason("en", "Une phrase inconnue d'un futur moteur.")).toBe(
      "Une phrase inconnue d'un futur moteur."
    );
    expect(i18n.reason("fr", "Le modèle estime cette adresse trompeuse")).toBe(
      "Le modèle estime cette adresse trompeuse"
    );
    expect(i18n.reason("en", "")).toBe("");
  });

  it("keeps the fr and en dictionaries structurally identical", () => {
    const keysOf = (o: I18nDict, prefix = ""): string[] =>
      Object.entries(o).flatMap(([k, v]) =>
        typeof v === "object" ? keysOf(v as I18nDict, `${prefix}${k}.`) : [`${prefix}${k}`]
      );
    expect(keysOf(i18n.STRINGS.en).sort()).toEqual(keysOf(i18n.STRINGS.fr).sort());
  });

  it("defaults to fr and validates values in t()/load()", async () => {
    expect(i18n.t("de")).toBe(i18n.STRINGS.fr);
    expect(i18n.t("en")).toBe(i18n.STRINGS.en);
    // Node has no browser storage: load() must still resolve to the default.
    await expect(i18n.load()).resolves.toBe("fr");
  });
});
