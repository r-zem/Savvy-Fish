import { describe, it, expect } from "vitest";
import { FeatureExtractor, type FeatureAssets } from "../core/lookalike/features.js";
import { MlUrlLookalikeEngine, mlUrlInput } from "../core/engines/ml-url.js";
import { normalize } from "../core/normalize.js";
import { decide } from "../core/score.js";
import type { Classifier } from "../core/ml/tree-model.js";
import type { Signal } from "../core/types.js";

const tinyAssets: FeatureAssets = { bigrams: { pa: 5, ay: 3 }, bigramTotal: 8, vocabSize: 2 };
const fx = new FeatureExtractor(tinyAssets);
const fixed = (p: number): Classifier => ({ async predict() { return p; } });

describe("MlUrlLookalikeEngine (CNN URL corroboratif)", () => {
  // Garde de forme (contrat d'entrée, cf. garde-fou A/B de run-url-train.sh) :
  // la forme SANS slash est un artefact de feed (p≈1 sur 99,3 % des hôtes
  // légitimes) et la racine `/` est l'angle mort du modèle — dans les deux cas
  // le moteur doit se taire, quel que soit l'avis du classifieur.
  describe("garde de forme", () => {
    it("se tait sur un host nu (forme OOD) et sur la racine", async () => {
      const e = new MlUrlLookalikeEngine(fx, fixed(0.9999), 0.5);
      expect(await e.analyze(normalize("https://weird-domain.xyz"))).toHaveLength(0);
      expect(await e.analyze(normalize("https://weird-domain.xyz/"))).toHaveLength(0);
    });
    it("tourne sur un chemin non trivial ou une query", async () => {
      const e = new MlUrlLookalikeEngine(fx, fixed(0.9999), 0.5);
      expect(await e.analyze(normalize("https://weird-domain.xyz/wp/login.php"))).toHaveLength(1);
      expect(await e.analyze(normalize("https://weird-domain.xyz/?id=42"))).toHaveLength(1);
    });
    it("se tait sur les schémas non-http(s)", async () => {
      const e = new MlUrlLookalikeEngine(fx, fixed(0.9999), 0.5);
      expect(await e.analyze(normalize("ftp://files.example.org/pub/x"))).toHaveLength(0);
    });
    it("mlUrlInput expose la même règle (pour les autres consommateurs)", () => {
      expect(mlUrlInput(normalize("https://a.xyz"))).toBeNull();
      expect(mlUrlInput(normalize("https://a.xyz/"))).toBeNull();
      expect(mlUrlInput(normalize("https://a.xyz/p"))).toBe("https://a.xyz/p");
    });
  });

  // Invariant anti-skew, miroir de « Entrée ML = host seul » du CNN domaines
  // mais INVERSE : ce corpus est fait d'URLs complètes, le classifieur doit
  // recevoir EXACTEMENT l'URL de navigation — jamais un host nu reconstruit.
  it("feeds the classifier the EXACT navigation URL (never a rebuilt bare host)", async () => {
    const seen: string[] = [];
    const spy: Classifier = { async predict(_f, url) { seen.push(url ?? ""); return 0; } };
    const e = new MlUrlLookalikeEngine(fx, spy, 0.5);
    await e.analyze(normalize("https://account.example.xyz/authorize?app=mail&state=abc"));
    expect(seen).toEqual(["https://account.example.xyz/authorize?app=mail&state=abc"]);
  });

  it("never flags a known-legit brand domain, even on a deep path", async () => {
    const e = new MlUrlLookalikeEngine(fx, fixed(0.9999), 0.5);
    expect(await e.analyze(normalize("https://paypal.com/webapps/evil-looking/path"))).toHaveLength(0);
  });

  it("does not leak", () => {
    expect(new MlUrlLookalikeEngine(fx, fixed(0), 0.5).mayLeakData).toBe(false);
  });

  // Contrat structurel du moteur : JAMAIS rouge seul, dans TOUS les modes —
  // sévérité max 0.9 × weight 0.8 = 0.72 < block 0.75. Le rouge exige une
  // corroboration (noisy-OR).
  describe("jamais block seul (poids réduit)", () => {
    const url = "https://weird-domain.xyz/wp/login.php";

    it("saturé, seul ⇒ caution, pas block — en medium, high et low", async () => {
      const modes = { low: 0.5, medium: 0.5, high: 0.3 };
      for (const mode of ["medium", "high", "low"] as const) {
        const e = new MlUrlLookalikeEngine(fx, fixed(0.9999), 0.5, undefined, modes);
        e.setSeverity(mode);
        const sigs = await e.analyze(normalize(url));
        expect(sigs).toHaveLength(1);
        expect(sigs[0]!.weight).toBe(0.8);
        expect(sigs[0]!.severity * sigs[0]!.weight).toBeLessThan(0.75);
        expect(decide("", sigs).level).toBe("caution");
      }
    });

    it("près du seuil, seul ⇒ silencieux (0.4 × 0.8 = 0.32 < caution 0.4) : ne fait que corroborer", async () => {
      const e = new MlUrlLookalikeEngine(fx, fixed(0.51), 0.5);
      const sigs = await e.analyze(normalize(url));
      expect(sigs).toHaveLength(1);
      expect(decide("", sigs).level).toBe("ok");
    });

    it("corroboré par un autre signal, le noisy-OR atteint le block", async () => {
      const e = new MlUrlLookalikeEngine(fx, fixed(0.9999), 0.5);
      const sigs = await e.analyze(normalize(url));
      const other: Signal = { engine: "lookalike", kind: "lookalike.combosquat", severity: 0.5, weight: 0.85, detail: "" };
      expect(decide("", sigs).level).toBe("caution");
      expect(decide("", [...sigs, other]).level).toBe("block");
    });
  });

  describe("sévérité par mode (seuils de cnn_url_meta)", () => {
    const modes = { low: 0.9, medium: 0.5, high: 0.3 };
    const url = "https://weird-domain.xyz/wp/login.php";

    it("high abaisse le seuil effectif", async () => {
      const e = new MlUrlLookalikeEngine(fx, fixed(0.4), 0.5, undefined, modes);
      expect(await e.analyze(normalize(url))).toHaveLength(0);
      e.setSeverity("high");
      expect(await e.analyze(normalize(url))).toHaveLength(1);
    });

    it("dégradation douce : sans table, setSeverity ne déplace pas le seuil", async () => {
      const e = new MlUrlLookalikeEngine(fx, fixed(0.4), 0.5);
      e.setSeverity("high");
      expect(await e.analyze(normalize(url))).toHaveLength(0);
    });
  });

  // P4 : même mécanique que le CNN domaines — percentile du logit depuis SA
  // table (cnn_url_meta), formulation identique (déjà traduite par i18n).
  it("detail P4 : percentile du logit du banc URL, jamais la proba brute", async () => {
    const table = Array.from({ length: 99 }, (_, i) => i + 1);
    const rawBacked: Classifier = {
      async predict() { return 1 / (1 + Math.exp(-87.5)); },
      async predictRaw() { return 87.5; },
    };
    const e = new MlUrlLookalikeEngine(fx, rawBacked, 0.5, table);
    const sigs = await e.analyze(normalize("https://weird-domain.xyz/wp/login.php"));
    expect(sigs[0]!.detail).toBe(
      "Ressemblance avec les hameçonnages connus : forte (plus marquée que 87 % des cas recensés)",
    );
    expect(sigs[0]!.kind).toBe("ml.url");
    expect(sigs[0]!.debug).toMatchObject({ logit: 87.5, percentile: 87 });
  });
});
