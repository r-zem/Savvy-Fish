import type { Allowlist } from "../../core/types.js";

// Platform-side storage for the user allowlist. Backed by
// chrome.storage.local / browser.storage.local, with an IN-MEMORY MIRROR (a
// Set) so the orchestrator's `has()` can stay synchronous. The mirror is loaded
// once at startup and kept in sync via storage.onChanged, so two contexts
// (service worker + popup) never drift.
//
// This is 100% local state: the allowlist never leaves the device. There is no
// `@types/chrome` in this project, so we describe the tiny slice of the storage
// API we use and read the global defensively (Firefox `browser`, else Chrome
// `chrome`). With no storage global present (Node, eval, unit tests) the class
// degrades to a pure in-memory allowlist: `persist()` is a no-op, everything
// else works — handy for testing without a browser.

const STORAGE_KEY = "phishguard.allowlist";

interface StorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}
interface StorageAreaLike {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}
interface StorageNamespaceLike {
  local: StorageAreaLike;
  onChanged: {
    addListener(
      cb: (changes: Record<string, StorageChange>, areaName: string) => void,
    ): void;
  };
}

function getStorage(): StorageNamespaceLike | undefined {
  const g = globalThis as unknown as {
    browser?: { storage?: StorageNamespaceLike };
    chrome?: { storage?: StorageNamespaceLike };
  };
  return g.browser?.storage ?? g.chrome?.storage;
}

export class UserAllowlist implements Allowlist {
  private readonly mirror = new Set<string>();

  private constructor(private readonly storage: StorageNamespaceLike | undefined) {}

  /**
   * Loads the persisted set and wires up live resync. Call once at startup on
   * each platform (background / service worker) and inject the instance into
   * `evaluateUrl`. After this resolves, `has()` is synchronous and correct.
   */
  static async load(): Promise<UserAllowlist> {
    const storage = getStorage();
    const self = new UserAllowlist(storage);
    if (storage) {
      const raw = await storage.local.get(STORAGE_KEY);
      self.replaceFrom(raw[STORAGE_KEY]);
      storage.onChanged.addListener((changes, area) => {
        if (area !== "local" || !(STORAGE_KEY in changes)) return;
        self.replaceFrom(changes[STORAGE_KEY]?.newValue);
      });
    }
    return self;
  }

  /** Synchronous, backed by the in-memory mirror. */
  has(registrableDomain: string): boolean {
    return this.mirror.has(registrableDomain.toLowerCase());
  }

  list(): string[] {
    return [...this.mirror].sort();
  }

  async add(registrableDomain: string): Promise<void> {
    const d = registrableDomain.toLowerCase();
    if (this.mirror.has(d)) return;
    this.mirror.add(d); // optimistic: has() is correct before persist resolves
    await this.persist();
  }

  async remove(registrableDomain: string): Promise<void> {
    const d = registrableDomain.toLowerCase();
    if (!this.mirror.delete(d)) return;
    await this.persist();
  }

  private async persist(): Promise<void> {
    if (!this.storage) return; // no browser storage (Node/tests): in-memory only
    await this.storage.local.set({ [STORAGE_KEY]: [...this.mirror] });
  }

  private replaceFrom(value: unknown): void {
    this.mirror.clear();
    if (Array.isArray(value)) {
      for (const v of value) if (typeof v === "string") this.mirror.add(v.toLowerCase());
    }
  }
}
