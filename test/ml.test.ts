import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { FeatureExtractor, FEATURE_NAMES, type FeatureAssets } from "../core/lookalike/features.js";
import { TreeModel } from "../core/ml/tree-model.js";
import { MlLookalikeEngine } from "../core/engines/ml-lookalike.js";
import { normalize } from "../core/normalize.js";
import { decide } from "../core/score.js";
import type { Classifier } from "../core/ml/tree-model.js";

const ART = join(dirname(fileURLToPath(import.meta.url)), "..", "train", "artifacts");
const tinyAssets: FeatureAssets = { bigrams: { pa: 5, ay: 3 }, bigramTotal: 8, vocabSize: 2 };

describe("FeatureExtractor", () => {
  const fx = new FeatureExtractor(tinyAssets);
  const idx = (name: string) => FEATURE_NAMES.indexOf(name as (typeof FEATURE_NAMES)[number]);

  it("produces one value per feature name", () => {
    expect(fx.extract(normalize("https://secure-paypal.com/"))).toHaveLength(FEATURE_NAMES.length);
  });
  it("detects affixes and brand proximity on a combosquat", () => {
    const f = fx.extract(normalize("https://secure-paypal.com/"));
    expect(f[idx("has_affix")]).toBe(1);
    expect(f[idx("num_hyphens")]).toBe(1);
    expect(f[idx("min_brand_distance")]).toBe(0); // contains exact "paypal" token
  });
  it("is deterministic", () => {
    const a = fx.extract(normalize("https://peypol.com/"));
    const b = fx.extract(normalize("https://peypol.com/"));
    expect(a).toEqual(b);
  });
});

// Cross-validates the pure-TS evaluator against the probabilities Python produced
// at training time. Skips gracefully if the model hasn't been trained.
describe("TreeModel vs Python parity", () => {
  const dumpPath = join(ART, "model_dump.json");
  const checkPath = join(ART, "check_vectors.json");
  const ready = existsSync(dumpPath) && existsSync(checkPath);

  it.runIf(ready)("matches LightGBM probabilities on held-out vectors", async () => {
    const model = TreeModel.fromDump(JSON.parse(readFileSync(dumpPath, "utf8")));
    const checks: { x: number[]; p: number }[] = JSON.parse(readFileSync(checkPath, "utf8"));
    for (const { x, p } of checks) {
      expect(Math.abs((await model.predict(x)) - p)).toBeLessThan(1e-6);
    }
  });

  it.runIf(ready)("predictRaw is the pre-sigmoid margin of predict", async () => {
    const model = TreeModel.fromDump(JSON.parse(readFileSync(dumpPath, "utf8")));
    const checks: { x: number[] }[] = JSON.parse(readFileSync(checkPath, "utf8"));
    for (const { x } of checks) {
      const raw = await model.predictRaw(x);
      expect(Math.abs(1 / (1 + Math.exp(-raw)) - (await model.predict(x)))).toBeLessThan(1e-12);
    }
  });
});

describe("MlLookalikeEngine", () => {
  const fx = new FeatureExtractor(tinyAssets);
  const fixed = (p: number): Classifier => ({ async predict() { return p; } });

  it("emits nothing below threshold", async () => {
    const e = new MlLookalikeEngine(fx, fixed(0.3), 0.5);
    expect(await e.analyze(normalize("https://weird-domain.xyz/"))).toHaveLength(0);
  });
  it("emits a scaled signal above threshold", async () => {
    const e = new MlLookalikeEngine(fx, fixed(0.99), 0.5);
    const sigs = await e.analyze(normalize("https://weird-domain.xyz/"));
    expect(sigs).toHaveLength(1);
    expect(sigs[0]!.severity).toBeGreaterThan(0.8);
  });
  it("never flags a known-legit brand domain, even if the model says so", async () => {
    const e = new MlLookalikeEngine(fx, fixed(0.99), 0.5);
    expect(await e.analyze(normalize("https://paypal.com/"))).toHaveLength(0);
  });
  it("does not leak", () => {
    expect(new MlLookalikeEngine(fx, fixed(0), 0.5).mayLeakData).toBe(false);
  });

  // Invariant anti-skew (CLAUDE.md « Entrée ML = host seul », 2026-07-04) : le corpus d'entraînement est
  // du `https://<hostname>` nu, donc le classifieur doit recevoir EXACTEMENT
  // cette forme — jamais le chemin/query, hors-distribution pour le CNN.
  it("feeds the classifier the host-only training form, path/query ignored", async () => {
    const seen: string[] = [];
    const spy: Classifier = { async predict(_f, url) { seen.push(url ?? ""); return 0; } };
    const e = new MlLookalikeEngine(fx, spy, 0.5);
    await e.analyze(normalize("https://account.example.xyz/authorize?app=mail&state=abc"));
    await e.analyze(normalize("https://account.example.xyz"));
    expect(seen).toEqual(["https://account.example.xyz", "https://account.example.xyz"]);
  });

  // Sévérité utilisateur (décision 2026-07-08, réglage popup « Protection ») :
  // un seuil ML par mode (thresholds du méta) + cap P2 en low — le ML SEUL ne
  // peut plus bloquer, le rouge exige corroboration. medium = défaut calibré :
  // sans setSeverity, comportement identique à avant la feature.
  describe("sévérité (low = Réduite / medium = Modérée / high = Renforcée)", () => {
    const modes = { low: 0.9, medium: 0.5, high: 0.3 };

    it("medium par défaut : la table par mode ne change rien sans setSeverity", async () => {
      const sans = new MlLookalikeEngine(fx, fixed(0.7), 0.5);
      const avec = new MlLookalikeEngine(fx, fixed(0.7), 0.5, undefined, modes);
      const [a] = await sans.analyze(normalize("https://weird-domain.xyz/"));
      const [b] = await avec.analyze(normalize("https://weird-domain.xyz/"));
      expect(b!.severity).toBe(a!.severity);
    });

    it("high abaisse le seuil effectif : un p sous le seuil medium déclenche", async () => {
      const e = new MlLookalikeEngine(fx, fixed(0.4), 0.5, undefined, modes);
      expect(await e.analyze(normalize("https://weird-domain.xyz/"))).toHaveLength(0);
      e.setSeverity("high");
      expect(await e.analyze(normalize("https://weird-domain.xyz/"))).toHaveLength(1);
    });

    it("low relève le seuil effectif : un p au-dessus du seuil medium se tait", async () => {
      const e = new MlLookalikeEngine(fx, fixed(0.7), 0.5, undefined, modes);
      e.setSeverity("low");
      expect(await e.analyze(normalize("https://weird-domain.xyz/"))).toHaveLength(0);
    });

    it("low plafonne la sévérité : le ML seul saturé donne caution, jamais block", async () => {
      const e = new MlLookalikeEngine(fx, fixed(0.9999), 0.5, undefined, modes);
      e.setSeverity("low");
      const sigs = await e.analyze(normalize("https://weird-domain.xyz/"));
      expect(sigs).toHaveLength(1);
      expect(sigs[0]!.severity).toBe(0.8); // cap P2 : 0.8 × 0.85 = 0.68 < block 0.75
      expect(decide("", sigs).level).toBe("caution");
    });

    it("le cap ne s'applique qu'en low : saturé en high (et medium) reste bloquant seul", async () => {
      const e = new MlLookalikeEngine(fx, fixed(0.9999), 0.5, undefined, modes);
      e.setSeverity("high");
      const sigs = await e.analyze(normalize("https://weird-domain.xyz/"));
      expect(sigs[0]!.severity).toBeGreaterThan(0.8);
      expect(decide("", sigs).level).toBe("block");
    });

    it("dégradation douce : sans table (ou mode absent), setSeverity ne déplace pas le seuil", async () => {
      const e = new MlLookalikeEngine(fx, fixed(0.4), 0.5);
      e.setSeverity("high");
      expect(await e.analyze(normalize("https://weird-domain.xyz/"))).toHaveLength(0);
    });
  });

  // P4 : la proba brute ne sort JAMAIS dans le detail (saturée à p≈1.00 au-delà
  // du seuil, elle déguise une fausse certitude). Le detail situe le logit dans
  // la distribution des phishing du banc ; p/logit restent dans signal.debug.
  describe("detail P4 (jamais de proba brute)", () => {
    // Table P1..P99 synthétique : la valeur du percentile k vaut k.
    const table = Array.from({ length: 99 }, (_, i) => i + 1);
    const rawBacked = (logit: number): Classifier => ({
      async predict() { return 1 / (1 + Math.exp(-logit)); },
      async predictRaw() { return logit; },
    });

    it("shows a bench percentile with its level word, not p, when the backend exposes the logit", async () => {
      const e = new MlLookalikeEngine(fx, rawBacked(87.5), 0.5, table);
      const sigs = await e.analyze(normalize("https://weird-domain.xyz/"));
      expect(sigs).toHaveLength(1);
      expect(sigs[0]!.detail).toBe(
        "Ressemblance avec les hameçonnages connus : forte (plus marquée que 87 % des cas recensés)",
      );
      expect(sigs[0]!.detail).not.toMatch(/p=/);
      expect(sigs[0]!.debug).toMatchObject({ logit: 87.5, percentile: 87 });
      expect(sigs[0]!.debug!.p).toBeCloseTo(1, 6);
    });

    it("grades the level word: nette < 70, forte 70-90, très forte > 90", async () => {
      const at = async (logit: number) =>
        (await new MlLookalikeEngine(fx, rawBacked(logit), 0.5, table).analyze(
          normalize("https://weird-domain.xyz/"),
        ))[0]!.detail;
      expect(await at(60.2)).toContain(": nette (");
      expect(await at(90.5)).toContain(": forte (");
      expect(await at(91.5)).toContain(": très forte (");
    });

    it("clamps the displayed percentile to 99 above the bench max", async () => {
      const e = new MlLookalikeEngine(fx, rawBacked(1000), 0.5, table);
      const sigs = await e.analyze(normalize("https://weird-domain.xyz/"));
      expect(sigs[0]!.detail).toContain("très forte (plus marquée que 99 %");
    });

    it("falls back to a numberless sentence without percentile table", async () => {
      const e = new MlLookalikeEngine(fx, rawBacked(10), 0.5);
      const sigs = await e.analyze(normalize("https://weird-domain.xyz/"));
      expect(sigs[0]!.detail).toBe("Le modèle estime cette adresse trompeuse");
      expect(sigs[0]!.detail).not.toMatch(/p=|%/);
    });

    it("falls back likewise when the backend only outputs the probability", async () => {
      const e = new MlLookalikeEngine(fx, fixed(0.99), 0.5, table);
      const sigs = await e.analyze(normalize("https://weird-domain.xyz/"));
      expect(sigs[0]!.detail).toBe("Le modèle estime cette adresse trompeuse");
      expect(sigs[0]!.debug).toMatchObject({ p: 0.99 });
    });
  });
});
