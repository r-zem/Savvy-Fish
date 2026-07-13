import { describe, it, expect } from "vitest";
import { PAUSE_DURATION_MS, PAUSE_KEY, PauseState, parsePauseUntil } from "../platform/shared/pause.js";
import type { StorageChange, StorageNamespaceLike } from "../platform/shared/user-allowlist.js";

// Pause temporaire (suggestion #7) : UN timestamp d'expiration persisté
// (phishguard.pauseUntil), miroir mémoire synchrone + resync onChanged — même
// moule que UserAllowlist/severity. La durée est LA constante PAUSE_DURATION_MS
// (30 min, décision produit — pas un réglage), verrouillée ici.

type Listener = (changes: Record<string, StorageChange>, areaName: string) => void;

function fakeStorage(initial: Record<string, unknown>) {
  const listeners: Listener[] = [];
  const data = { ...initial };
  const writes: Record<string, unknown>[] = [];
  const storage: StorageNamespaceLike = {
    local: {
      get: async () => data,
      set: async (items) => {
        Object.assign(data, items);
        writes.push(items);
      },
    },
    onChanged: { addListener: (cb) => void listeners.push(cb) },
  };
  const fire = (changes: Record<string, StorageChange>, area = "local") =>
    listeners.forEach((cb) => cb(changes, area));
  return { storage, fire, writes };
}

describe("PAUSE_DURATION_MS — la décision produit", () => {
  it("vaut 30 min (changer d'avis = changer la constante, pas un flag)", () => {
    expect(PAUSE_DURATION_MS).toBe(30 * 60 * 1000);
  });
});

describe("parsePauseUntil", () => {
  it("accepte un timestamp plausible, replie tout le reste sur 0", () => {
    expect(parsePauseUntil(1752403200000)).toBe(1752403200000);
    expect(parsePauseUntil(undefined)).toBe(0); // clé jamais écrite
    expect(parsePauseUntil(0)).toBe(0);
    expect(parsePauseUntil(-5)).toBe(0);
    expect(parsePauseUntil(NaN)).toBe(0);
    expect(parsePauseUntil("1752403200000")).toBe(0);
    expect(parsePauseUntil({})).toBe(0);
  });
});

describe("PauseState", () => {
  it("sans storage (Node/tests) : pur mémoire, pause -> échéance à +PAUSE_DURATION_MS, resume -> 0", async () => {
    const state = await PauseState.load(undefined);
    expect(state.pausedUntil()).toBe(0);
    const now = Date.now();
    const until = await state.pause(now);
    expect(until).toBe(now + PAUSE_DURATION_MS);
    expect(state.pausedUntil(now)).toBe(until);
    await state.resume();
    expect(state.pausedUntil()).toBe(0);
  });

  it("l'expiration EST la reprise : une échéance passée se lit 0 sans nettoyage", async () => {
    const state = await PauseState.load(undefined);
    const now = Date.now();
    const until = await state.pause(now);
    expect(state.pausedUntil(until - 1)).toBe(until); // encore active à t-1
    expect(state.pausedUntil(until)).toBe(0); // inerte dès l'échéance
    expect(state.pausedUntil(until + 1)).toBe(0);
  });

  it("charge l'échéance persistée (et ignore une valeur corrompue)", async () => {
    const future = Date.now() + 60_000;
    const ok = await PauseState.load(fakeStorage({ [PAUSE_KEY]: future }).storage);
    expect(ok.pausedUntil()).toBe(future);
    const bad = await PauseState.load(fakeStorage({ [PAUSE_KEY]: "corrompu" }).storage);
    expect(bad.pausedUntil()).toBe(0);
  });

  it("persiste pause/resume sous PAUSE_KEY", async () => {
    const { storage, writes } = fakeStorage({});
    const state = await PauseState.load(storage);
    const until = await state.pause();
    expect(writes.at(-1)).toEqual({ [PAUSE_KEY]: until });
    await state.resume();
    expect(writes.at(-1)).toEqual({ [PAUSE_KEY]: 0 });
  });

  it("resync via onChanged (autre contexte), en ignorant autres clés et autres areas", async () => {
    const { storage, fire } = fakeStorage({});
    const state = await PauseState.load(storage);
    const future = Date.now() + 60_000;
    fire({ [PAUSE_KEY]: { newValue: future } });
    expect(state.pausedUntil()).toBe(future);
    fire({ "phishguard.theme": { newValue: "dark" } });
    expect(state.pausedUntil()).toBe(future);
    fire({ [PAUSE_KEY]: { newValue: 0 } }, "sync");
    expect(state.pausedUntil()).toBe(future);
    fire({ [PAUSE_KEY]: { newValue: 0 } });
    expect(state.pausedUntil()).toBe(0);
  });
});
