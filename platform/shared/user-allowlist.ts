import type { Allowlist } from "../../core/types.js";

// Platform-side storage for the user allowlist. Backed by
// chrome.storage.local / browser.storage.local, with an IN-MEMORY MIRROR (a
// Set) so the orchestrator's `has()` can stay synchronous. The mirror is loaded
// once at startup and kept in sync via storage.onChanged, so two contexts
// (service worker + popup) never drift.
//
// TWO TIERS (décision utilisateur 2026-07-05, fin de l'« in-silençable »):
//   - the ORDINARY set silences the suspicion engines (asymmetric bypass);
//   - the OVERRIDE set additionally silences the blocklist (certainty engine),
//     for domains the user force-trusted DESPITE a blocklist match, behind the
//     reinforced interstitial confirmation. Override implies ordinary trust:
//     `has()` is the union, `hasBlocklistOverride()` is the override set alone.
// Both are persisted (two storage keys) and resynced together.
//
// This is 100% local state: the allowlist never leaves the device. There is no
// `@types/chrome` in this project, so we describe the tiny slice of the storage
// API we use and read the global defensively (Firefox `browser`, else Chrome
// `chrome`). With no storage global present (Node, eval, unit tests) the class
// degrades to a pure in-memory allowlist: `persist()` is a no-op, everything
// else works — handy for testing without a browser.

const STORAGE_KEY = "phishguard.allowlist";
const STORAGE_KEY_OVERRIDE = "phishguard.allowlist.override";

// --- Export file format (popup list tools) ----------------------------------
// The popup can download the allowlist as JSON and merge such a file back in.
// The format is owned HERE, next to the storage it round-trips; the controller
// only wraps the snapshot in a small envelope (format/version/exportedAt).

export const ALLOWLIST_EXPORT_FORMAT = "phishguard-allowlist";

export interface AllowlistExportData {
  /** Ordinary tier (suspicion bypass). */
  trusted: string[];
  /** Reinforced tier (also silences the blocklist). */
  overrides: string[];
}

/**
 * Validate a user-picked file's parsed JSON into the two tiers, or null when
 * it is not an allowlist export at all. Lenient on extras (envelope fields,
 * future versions), strict on shape: at least one of `trusted`/`overrides`
 * must be an array. Entries are trimmed/lowercased and kept only when they
 * look like a registrable domain (a dot, no whitespace).
 */
export function parseAllowlistExport(value: unknown): AllowlistExportData | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;
  if (!Array.isArray(o.trusted) && !Array.isArray(o.overrides)) return null;
  const harvest = (v: unknown): string[] => {
    if (!Array.isArray(v)) return [];
    const out: string[] = [];
    for (const item of v) {
      if (typeof item !== "string") continue;
      const d = item.trim().toLowerCase();
      if (d && d.includes(".") && !/\s/.test(d)) out.push(d);
    }
    return out;
  };
  return { trusted: harvest(o.trusted), overrides: harvest(o.overrides) };
}

export interface StorageChange {
  oldValue?: unknown;
  newValue?: unknown;
}
export interface StorageAreaLike {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}
export interface StorageNamespaceLike {
  local: StorageAreaLike;
  onChanged: {
    addListener(
      cb: (changes: Record<string, StorageChange>, areaName: string) => void,
    ): void;
  };
}

/** Shared by every platform module that persists/reads a setting (allowlist,
 *  severity): the defensive storage.local slice, Firefox `browser` first. */
export function getStorage(): StorageNamespaceLike | undefined {
  const g = globalThis as unknown as {
    browser?: { storage?: StorageNamespaceLike };
    chrome?: { storage?: StorageNamespaceLike };
  };
  return g.browser?.storage ?? g.chrome?.storage;
}

export class UserAllowlist implements Allowlist {
  /** Ordinary trust (suspicion bypass). */
  private readonly mirror = new Set<string>();
  /** Reinforced trust (also silences the blocklist). Subset semantics: every
   *  override entry is also considered trusted by `has()`. */
  private readonly overrides = new Set<string>();

  private constructor(private readonly storage: StorageNamespaceLike | undefined) {}

  /**
   * Loads the persisted sets and wires up live resync. Call once at startup on
   * each platform (background / service worker) and inject the instance into
   * `evaluateUrl`. After this resolves, `has()` is synchronous and correct.
   */
  static async load(): Promise<UserAllowlist> {
    const storage = getStorage();
    const self = new UserAllowlist(storage);
    if (storage) {
      const raw = await storage.local.get([STORAGE_KEY, STORAGE_KEY_OVERRIDE]);
      self.replaceInto(self.mirror, raw[STORAGE_KEY]);
      self.replaceInto(self.overrides, raw[STORAGE_KEY_OVERRIDE]);
      storage.onChanged.addListener((changes, area) => {
        if (area !== "local") return;
        if (STORAGE_KEY in changes) self.replaceInto(self.mirror, changes[STORAGE_KEY]?.newValue);
        if (STORAGE_KEY_OVERRIDE in changes)
          self.replaceInto(self.overrides, changes[STORAGE_KEY_OVERRIDE]?.newValue);
      });
    }
    return self;
  }

  /** Synchronous, backed by the in-memory mirrors. Override implies trust. */
  has(registrableDomain: string): boolean {
    const d = registrableDomain.toLowerCase();
    return this.mirror.has(d) || this.overrides.has(d);
  }

  /** True only for domains force-trusted past a blocklist match. */
  hasBlocklistOverride(registrableDomain: string): boolean {
    return this.overrides.has(registrableDomain.toLowerCase());
  }

  /** Every trusted domain (ordinary ∪ override), sorted. */
  list(): string[] {
    return [...new Set([...this.mirror, ...this.overrides])].sort();
  }

  async add(registrableDomain: string): Promise<void> {
    const d = registrableDomain.toLowerCase();
    if (this.mirror.has(d)) return;
    this.mirror.add(d); // optimistic: has() is correct before persist resolves
    await this.persist();
  }

  /**
   * Force-trust a domain DESPITE a blocklist match (reinforced confirmation).
   * Silences the blocklist for it durably. Does not need a separate ordinary
   * entry — `has()`/`list()` treat overrides as trusted too.
   */
  async addOverride(registrableDomain: string): Promise<void> {
    const d = registrableDomain.toLowerCase();
    if (this.overrides.has(d)) return;
    this.overrides.add(d);
    await this.persist();
  }

  /** Snapshot of both tiers (sorted), for the popup's JSON export. */
  exportData(): AllowlistExportData {
    return { trusted: [...this.mirror].sort(), overrides: [...this.overrides].sort() };
  }

  /**
   * Merge an exported file back in (popup import): pure union, never removes
   * anything. A domain listed as override keeps/regains its reinforced tier —
   * importing restores a backup, the reinforced friction was paid when the
   * override was first created. Returns how many domains were not trusted at
   * all before (the popup's feedback count).
   */
  async importData(data: AllowlistExportData): Promise<number> {
    const sizeBefore = this.mirror.size + this.overrides.size;
    let added = 0;
    for (const raw of data.trusted) {
      const d = raw.toLowerCase();
      if (!this.has(d)) added++;
      this.mirror.add(d);
    }
    for (const raw of data.overrides) {
      const d = raw.toLowerCase();
      if (!this.has(d)) added++;
      this.overrides.add(d);
    }
    if (this.mirror.size + this.overrides.size !== sizeBefore) await this.persist();
    return added;
  }

  /** Empty BOTH tiers (popup « Vider », behind its inline confirmation). */
  async clear(): Promise<void> {
    if (this.mirror.size === 0 && this.overrides.size === 0) return;
    this.mirror.clear();
    this.overrides.clear();
    await this.persist();
  }

  /** Remove all trust for a domain (both tiers). */
  async remove(registrableDomain: string): Promise<void> {
    const d = registrableDomain.toLowerCase();
    const changed = this.mirror.delete(d) || this.overrides.delete(d);
    if (!changed) return;
    await this.persist();
  }

  private async persist(): Promise<void> {
    if (!this.storage) return; // no browser storage (Node/tests): in-memory only
    await this.storage.local.set({
      [STORAGE_KEY]: [...this.mirror],
      [STORAGE_KEY_OVERRIDE]: [...this.overrides],
    });
  }

  private replaceInto(target: Set<string>, value: unknown): void {
    target.clear();
    if (Array.isArray(value)) {
      for (const v of value) if (typeof v === "string") target.add(v.toLowerCase());
    }
  }
}
