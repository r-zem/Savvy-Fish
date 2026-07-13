import { describe, it, expect } from "vitest";
import { UrlLureEngine } from "../core/engines/url-lure.js";
import { normalize } from "../core/normalize.js";
import { decide } from "../core/score.js";
import type { Signal } from "../core/types.js";

const engine = new UrlLureEngine();
const analyze = (url: string) => engine.analyze(normalize(url));

describe("UrlLureEngine (leurres d'URL déterministes)", () => {
  it("est un moteur de suspicion local (bypassable, zéro fuite)", () => {
    expect(engine.mayLeakData).toBe(false);
    expect(engine.bypassableByAllowlist).toBe(true);
  });

  describe("userinfo @", () => {
    it("userinfo en forme de domaine (suffixe ICANN) ⇒ block seul", async () => {
      const sigs = await analyze("https://google.com@evil-site.tld/login");
      expect(sigs).toHaveLength(1);
      expect(sigs[0]!.kind).toBe("lure.userinfo");
      expect(sigs[0]!.detail).toContain("google.com");
      expect(decide("", sigs).level).toBe("block");
    });

    it("userinfo simple (pas une forme de domaine) ⇒ caution seul", async () => {
      const sigs = await analyze("https://admin@evil-site.tld/");
      expect(sigs).toHaveLength(1);
      expect(sigs[0]!.kind).toBe("lure.userinfo");
      expect(decide("", sigs).level).toBe("caution");
    });

    it("basic auth vers un hôte local/privé ⇒ silence (NAS, routeur)", async () => {
      expect(await analyze("https://admin@nas.local/")).toHaveLength(0);
      expect(await analyze("http://user@192.168.1.1/")).toHaveLength(0);
    });

    it("jamais sur un domaine de marque connu (court-circuit known-legit)", async () => {
      expect(await analyze("https://admin@google.com/")).toHaveLength(0);
    });
  });

  describe("IP littérale", () => {
    it("IP publique nue ⇒ caution", async () => {
      const sigs = await analyze("http://45.33.32.156/secure/login");
      expect(sigs).toHaveLength(1);
      expect(sigs[0]!.kind).toBe("lure.ip_host");
      expect(decide("", sigs).level).toBe("caution");
    });

    it("IP obfusquée (hex/entier, normalisée par le parseur) ⇒ quasi-block, block corroboré", async () => {
      for (const url of ["http://0x2d.0x21.0x20.0x9c/x", "http://757997724/x"]) {
        const sigs = await analyze(url);
        expect(sigs).toHaveLength(1);
        expect(sigs[0]!.kind).toBe("lure.ip_host");
        expect(sigs[0]!.severity).toBe(0.85);
        expect(decide("", sigs).level).toBe("caution"); // 0.7225 < block 0.75 seul
        const other: Signal = { engine: "ml-url-lookalike", kind: "ml.url", severity: 0.4, weight: 0.8, detail: "" };
        expect(decide("", [...sigs, other]).level).toBe("block");
      }
    });

    it("IP privée / loopback / CGNAT ⇒ silence", async () => {
      for (const url of [
        "http://192.168.1.1/admin",
        "http://10.0.0.5/",
        "http://127.0.0.1:8080/app",
        "http://172.16.4.2/",
        "http://100.64.0.7/",
        "http://[::1]/",
      ]) {
        expect(await analyze(url), url).toHaveLength(0);
      }
    });
  });

  describe("redirection embarquée", () => {
    it("query portant une URL absolue vers une marque connue ⇒ caution", async () => {
      const sigs = await analyze("https://promo.tracker-site.ru/go?to=https://paypal.com/signin");
      expect(sigs).toHaveLength(1);
      expect(sigs[0]!.kind).toBe("lure.redirect");
      expect(sigs[0]!.detail).toContain("paypal.com");
      expect(decide("", sigs).level).toBe("caution");
    });

    it("URL encodée en query (décodée par URLSearchParams) ⇒ détectée", async () => {
      const sigs = await analyze("https://promo.tracker-site.ru/go?to=https%3A%2F%2Fpaypal.com%2Fsignin");
      expect(sigs).toHaveLength(1);
      expect(sigs[0]!.kind).toBe("lure.redirect");
    });

    it("vers un autre registrable quelconque ⇒ silencieux seul, mais ouvre la porte (≥ 0.35) et corrobore", async () => {
      const sigs = await analyze("https://some-shop.io/track?next=https://other-place.net/x");
      expect(sigs).toHaveLength(1);
      const contribution = sigs[0]!.severity * sigs[0]!.weight;
      expect(contribution).toBeGreaterThanOrEqual(0.35);
      expect(decide("", sigs).level).toBe("ok");
      const mlUrl: Signal = { engine: "ml-url-lookalike", kind: "ml.url", severity: 0.4, weight: 0.8, detail: "" };
      expect(decide("", [mlUrl]).level).toBe("ok"); // 0.32 seul : rien
      expect(decide("", [...sigs, mlUrl]).level).toBe("caution"); // corroboration noisy-OR
    });

    it("même registrable ⇒ silence (SSO interne, liens canoniques)", async () => {
      expect(await analyze("https://auth.some-shop.io/login?next=https://app.some-shop.io/home")).toHaveLength(0);
    });
  });

  describe("port exotique", () => {
    it("port non standard sur hôte public ⇒ corroboratif pur (sous la porte, jamais seul)", async () => {
      const sigs = await analyze("https://some-shop.io:8081/pay");
      expect(sigs).toHaveLength(1);
      expect(sigs[0]!.kind).toBe("lure.port");
      expect(sigs[0]!.severity * sigs[0]!.weight).toBeLessThan(0.35);
      expect(decide("", sigs).level).toBe("ok");
    });

    it("port par défaut du schéma ou hôte local ⇒ silence", async () => {
      expect(await analyze("https://some-shop.io:443/pay")).toHaveLength(0);
      expect(await analyze("http://localhost:3000/dev")).toHaveLength(0);
      expect(await analyze("http://intranet:8080/")).toHaveLength(0);
    });
  });

  it("émet UN SEUL signal, le plus fort (indices corrélés, pas de cumul noisy-OR)", async () => {
    const sigs = await analyze("https://paypal.com@45.33.32.156:8081/go?to=https://paypal.com/x");
    expect(sigs).toHaveLength(1);
    expect(sigs[0]!.kind).toBe("lure.userinfo"); // 0.765, devant l'IP et le port
  });

  it("reste muet sur les formes du banc hostname et les schémas non-http(s)", async () => {
    expect(await analyze("some-shop.io")).toHaveLength(0); // hostname nu (banc)
    expect(await analyze("https://www.some-shop.io/")).toHaveLength(0);
    expect(await analyze("ftp://files.example.org/pub")).toHaveLength(0);
  });
});
