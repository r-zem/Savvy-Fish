import { describe, it, expect } from "vitest";
import { initSeverity, parseSeverity, SEVERITY_KEY } from "../platform/shared/severity.js";
import type { StorageChange, StorageNamespaceLike } from "../platform/shared/user-allowlist.js";

// Câblage du réglage popup « Protection » (phishguard.severity) vers le moteur :
// lecture initiale + resync storage.onChanged, repli "medium" (défaut calibré)
// partout où la valeur manque ou n'a pas de storage (Node, banc, tests).

type Listener = (changes: Record<string, StorageChange>, areaName: string) => void;

function fakeStorage(initial: Record<string, unknown>) {
  const listeners: Listener[] = [];
  const storage: StorageNamespaceLike = {
    local: {
      get: async () => initial,
      set: async () => {},
    },
    onChanged: { addListener: (cb) => void listeners.push(cb) },
  };
  const fire = (changes: Record<string, StorageChange>, area = "local") =>
    listeners.forEach((cb) => cb(changes, area));
  return { storage, fire };
}

describe("parseSeverity", () => {
  it("accepte low/medium/high, replie tout le reste sur medium", () => {
    expect(parseSeverity("low")).toBe("low");
    expect(parseSeverity("high")).toBe("high");
    expect(parseSeverity("medium")).toBe("medium");
    expect(parseSeverity(undefined)).toBe("medium"); // clé jamais écrite
    expect(parseSeverity("paranoid")).toBe("medium"); // valeur d'une version future
    expect(parseSeverity(42)).toBe("medium");
  });
});

describe("initSeverity", () => {
  it("sans storage (Node/banc) : applique le défaut calibré medium", async () => {
    const applied: string[] = [];
    await initSeverity((s) => void applied.push(s), undefined);
    expect(applied).toEqual(["medium"]);
  });

  it("applique la valeur persistée puis chaque changement", async () => {
    const { storage, fire } = fakeStorage({ [SEVERITY_KEY]: "high" });
    const applied: string[] = [];
    await initSeverity((s) => void applied.push(s), storage);
    expect(applied).toEqual(["high"]);
    fire({ [SEVERITY_KEY]: { newValue: "low" } });
    fire({ [SEVERITY_KEY]: { newValue: "garbage" } }); // -> repli medium
    expect(applied).toEqual(["high", "low", "medium"]);
  });

  it("ignore les autres clés et les autres areas", async () => {
    const { storage, fire } = fakeStorage({});
    const applied: string[] = [];
    await initSeverity((s) => void applied.push(s), storage);
    expect(applied).toEqual(["medium"]); // clé absente -> défaut
    fire({ "phishguard.theme": { newValue: "dark" } });
    fire({ [SEVERITY_KEY]: { newValue: "high" } }, "sync");
    expect(applied).toEqual(["medium"]);
  });
});
