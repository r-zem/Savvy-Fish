import { describe, it, expect } from "vitest";
import { SeparatorSwapEngine, SUBDOMAIN_PREFIXES } from "../core/engines/separator-swap.js";
import { normalize } from "../core/normalize.js";

const legit = new Set(["tartampion.fr", "paypal.com", "amazon.com", "google.com", "univ-x.fr", "hopital-y.fr"]);
const engine = new SeparatorSwapEngine(legit);

describe("SeparatorSwapEngine", () => {
  it("ne lève rien sans tiret dans l'hôte", async () => {
    expect(await engine.analyze(normalize("https://tartampion.fr/"))).toHaveLength(0);
  });

  it("détecte un swap évident : cas-tartampion.fr → cas.tartampion.fr", async () => {
    const sigs = await engine.analyze(normalize("https://cas-tartampion.fr/"));
    expect(sigs).toHaveLength(1);
    expect(sigs[0]!.kind).toBe("separator-swap.legit_match");
    expect(sigs[0]!.severity).toBeGreaterThan(0.8);
  });

  it("détecte account-paypal.com → account.paypal.com", async () => {
    const sigs = await engine.analyze(normalize("https://account-paypal.com/"));
    expect(sigs).toHaveLength(1);
  });

  it("détecte webmail-hopital-y.fr → webmail.hopital-y.fr (tiret résiduel dans le domaine cible)", async () => {
    // Seul le PREMIER tiret est swappé ; hopital-y.fr reste intact comme domaine enregistrable.
    const sigs = await engine.analyze(normalize("https://webmail-hopital-y.fr/"));
    expect(sigs).toHaveLength(1);
  });

  it("ne signale pas si le préfixe n'est pas un label de service connu", async () => {
    // "mon" n'est pas dans SUBDOMAIN_PREFIXES → pas de signal (cas mon-entreprise.fr)
    expect(await engine.analyze(normalize("https://mon-tartampion.fr/"))).toHaveLength(0);
  });

  it("ne signale pas un domaine légitime lui-même (ex: t-mobile.com si dans la liste)", async () => {
    const legitWithTMobile = new Set([...legit, "t-mobile.com"]);
    const eng = new SeparatorSwapEngine(legitWithTMobile);
    expect(await eng.analyze(normalize("https://t-mobile.com/"))).toHaveLength(0);
  });

  it("ne signale pas si le domaine swappé n'est pas dans la liste blanche", async () => {
    // "login-inconnudomaine.fr" : login ∈ PREFIXES, mais "inconnudomaine.fr" ∉ legit
    expect(await engine.analyze(normalize("https://login-inconnudomaine.fr/"))).toHaveLength(0);
  });

  it("ne signale pas si le registrable domain de l'original est dans la liste blanche", async () => {
    // "login-paypal.com" mais paypal.com déjà dans legit en tant que registrableDomain
    // → condition 3 : le registrableDomain de l'original = "login-paypal.com" ∉ legit → passe
    // Mais si l'original était paypal.com directement, ça serait bloqué.
    // Test : visite de paypal.com avec tiret dans le sous-domaine → legitDomain = paypal.com → rejet
    const legitWithLoginPaypal = new Set([...legit, "login-paypal.com"]);
    const eng = new SeparatorSwapEngine(legitWithLoginPaypal);
    expect(await eng.analyze(normalize("https://login-paypal.com/"))).toHaveLength(0);
  });

  it("SUBDOMAIN_PREFIXES contient les entrées attendues", () => {
    expect(SUBDOMAIN_PREFIXES.has("cas")).toBe(true);
    expect(SUBDOMAIN_PREFIXES.has("webmail")).toBe(true);
    expect(SUBDOMAIN_PREFIXES.has("login")).toBe(true);
    expect(SUBDOMAIN_PREFIXES.has("sso")).toBe(true);
    expect(SUBDOMAIN_PREFIXES.has("mon")).toBe(false);
    expect(SUBDOMAIN_PREFIXES.has("entreprise")).toBe(false);
  });

  it("ne fuit pas de données", () => {
    expect(engine.mayLeakData).toBe(false);
  });
});
