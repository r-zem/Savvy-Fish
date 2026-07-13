import { describe, it, expect } from "vitest";
import { normalize } from "../core/normalize.js";
import { combine, corroborate, decide, DEFAULT_CONFIG } from "../core/score.js";
import {
  DOM_SIGNALS_ENGINE,
  sanitizeDomFacts,
  scoreDomSignals,
  type DomFacts,
} from "../core/engines/dom-signals.js";
import type { Signal } from "../core/types.js";

// Tests du scoreur des signaux DOM corroboratifs (suggestion #1). La COLLECTE
// vit dans ui/banner.js (hors typecheck) ; ici on verrouille l'interprétation
// pure : barème, gardes anti-FP et contrat « jamais block seuls ». Le câblage
// contrôleur (wantDomFacts, message dom-facts) est couvert par background.test.ts.

const TARGET = normalize("https://secure-account-update.top/login");

function facts(overrides: Partial<DomFacts> = {}): DomFacts {
  return { title: "", passwordFormActions: [], ...overrides };
}

describe("dom.password_form_foreign — formulaire de mot de passe étranger", () => {
  it("signale un formulaire qui poste vers un autre registrable", () => {
    const signals = scoreDomSignals(
      TARGET,
      facts({ passwordFormActions: ["https://evil-collect.top/gate.php"] }),
    );
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({
      engine: DOM_SIGNALS_ENGINE,
      kind: "dom.password_form_foreign",
      severity: 0.7,
      weight: 0.8,
    });
    expect(signals[0]!.detail).toContain("evil-collect.top");
  });

  it("reste muet quand le formulaire poste chez lui (même registrable, sous-domaine compris)", () => {
    const target = normalize("https://www.example-shop.com/login");
    for (const action of [
      "https://www.example-shop.com/auth",
      "https://sso.example-shop.com/session",
    ]) {
      expect(scoreDomSignals(target, facts({ passwordFormActions: [action] }))).toEqual([]);
    }
  });

  it("reste muet vers un domaine de marque connue (un kit poste vers SON collecteur, pas vers la marque)", () => {
    expect(
      scoreDomSignals(TARGET, facts({ passwordFormActions: ["https://paypal.com/checkout"] })),
    ).toEqual([]);
  });

  it("ignore les actions non-http(s) ou sans registrable", () => {
    const actions = [
      "javascript:void(0)",
      "mailto:x@y.z",
      "ftp://evil.top/up",
      "https://192.168.1.10/gate",
      "n'importe quoi",
    ];
    expect(scoreDomSignals(TARGET, facts({ passwordFormActions: actions }))).toEqual([]);
  });

  it("n'émet qu'UN signal même avec plusieurs formulaires étrangers", () => {
    const signals = scoreDomSignals(
      TARGET,
      facts({ passwordFormActions: ["https://a-evil.top/x", "https://b-evil.top/y"] }),
    );
    expect(signals).toHaveLength(1);
  });
});

describe("dom.brand_title — marque dans le titre d'un domaine sans lien", () => {
  it("signale une marque protégée dans le titre", () => {
    const signals = scoreDomSignals(TARGET, facts({ title: "Connexion PayPal — vérifiez votre compte" }));
    expect(signals).toHaveLength(1);
    expect(signals[0]).toMatchObject({ kind: "dom.brand_title", severity: 0.5, weight: 0.8 });
    expect(signals[0]!.detail).toContain("paypal");
  });

  it("matche sur la forme FOLDÉE (PayPa1, chiffres-leurres) — même skeleton que le lookalike", () => {
    expect(scoreDomSignals(TARGET, facts({ title: "PayPa1 – Login" }))).toHaveLength(1);
  });

  it("matche les marques multi-mots (le titre garde ses espaces, contrairement au hostname)", () => {
    const signals = scoreDomSignals(TARGET, facts({ title: "Wells Fargo Online Banking" }));
    expect(signals).toHaveLength(1);
    expect(signals[0]!.detail).toContain("wells fargo");
  });

  it("exige le mot entier : pas de FP sur un simple fragment", () => {
    for (const title of ["Applebee's Menu", "Rakutentest résultats", ""]) {
      expect(scoreDomSignals(TARGET, facts({ title }))).toEqual([]);
    }
  });
});

describe("contrat corroboratif (jamais rouge seuls) et gardes", () => {
  const bothFacts = facts({
    title: "Connexion PayPal",
    passwordFormActions: ["https://evil-collect.top/gate.php"],
  });

  it("registrable known-legit → silence total, même avec les deux faits", () => {
    expect(scoreDomSignals(normalize("https://paypal.com/signin"), bothFacts)).toEqual([]);
  });

  it("les deux faits sont indépendants : deux signaux, mais SOUS le seuil block même combinés", () => {
    const signals = scoreDomSignals(TARGET, bothFacts);
    expect(signals.map((s) => s.kind).sort()).toEqual([
      "dom.brand_title",
      "dom.password_form_foreign",
    ]);
    // 1-(0.44×0.60) = 0.736 < 0.75 : les signaux DOM seuls ne bloquent JAMAIS.
    expect(combine(signals)).toBeLessThan(DEFAULT_CONFIG.blockThreshold);
  });

  it("promotion par noisy-OR : caution 0.48 + formulaire → block ; + titre seul → caution renforcée", () => {
    const prior: Signal = { engine: "lookalike", kind: "lookalike.combosquat", severity: 0.6, weight: 0.8, detail: "d" };
    const caution = decide(TARGET.rawUrl, [prior]);
    expect(caution.level).toBe("caution");

    const form = scoreDomSignals(TARGET, facts({ passwordFormActions: ["https://evil-collect.top/x"] }));
    expect(corroborate(caution, form).level).toBe("block"); // 0.771

    const title = scoreDomSignals(TARGET, facts({ title: "Connexion PayPal" }));
    expect(corroborate(caution, title).level).toBe("caution"); // 0.688
  });
});

describe("corroborate — ré-évaluation monotone", () => {
  it("sans signaux supplémentaires, rend le MÊME verdict (aucun recalcul)", () => {
    const verdict = decide("https://x.top/", []);
    expect(corroborate(verdict, [])).toBe(verdict);
  });

  it("préserve userAllowlisted", () => {
    const verdict = decide("https://x.top/", [
      { engine: "e", kind: "k", severity: 0.6, weight: 0.8, detail: "d" },
    ]);
    verdict.userAllowlisted = true;
    const extra: Signal = { engine: DOM_SIGNALS_ENGINE, kind: "dom.brand_title", severity: 0.5, weight: 0.8, detail: "d" };
    expect(corroborate(verdict, [extra]).userAllowlisted).toBe(true);
  });
});

describe("sanitizeDomFacts — nettoyage du payload de message", () => {
  it("rejette les formes inexploitables", () => {
    for (const junk of [null, undefined, 42, "x", [], {}, { title: 3, passwordFormActions: "x" }]) {
      expect(sanitizeDomFacts(junk)).toBeNull();
    }
  });

  it("borne le titre (300) et les actions (8, chaînes non vides seulement)", () => {
    const clean = sanitizeDomFacts({
      title: "t".repeat(400),
      passwordFormActions: [...Array.from({ length: 10 }, (_, i) => `https://a${i}.top/`), 42, ""],
    });
    expect(clean).not.toBeNull();
    expect(clean!.title).toHaveLength(300);
    expect(clean!.passwordFormActions).toHaveLength(8);
    expect(clean!.passwordFormActions.every((a) => typeof a === "string" && a.length > 0)).toBe(true);
  });

  it("laisse passer des faits valides tels quels", () => {
    const input = { title: "PayPal", passwordFormActions: ["https://evil.top/g"] };
    expect(sanitizeDomFacts(input)).toEqual(input);
  });
});
