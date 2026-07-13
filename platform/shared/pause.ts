import { getStorage, type StorageNamespaceLike } from "./user-allowlist.js";

// Pause temporaire de la protection (suggestion #7, 2026-07-13) : l'utilisateur
// suspend TOUTE la protection depuis le popup — blocklist comprise : la pause
// remplace la désinstallation quand l'extension gêne ponctuellement, une pause
// qui bloque encore n'en serait pas une (contrairement à l'allowlist ordinaire,
// elle est bornée dans le temps et reprend toute seule).
//
// État = UN timestamp d'expiration dans storage.local (pattern allowlist : la
// mémoire du worker MV3 est perdable, l'échéance ne doit pas l'être), avec
// miroir mémoire synchrone pour le contrôleur + resync via storage.onChanged.
// Aucun timer : l'échéance est testée à chaque navigation, l'expiration vaut
// reprise. Sans storage (Node, banc, tests) : pur mémoire, tout fonctionne.

/** Durée de la pause. DÉCISION PRODUIT (2026-07-13, révisée le jour même :
 *  30 min, initialement 24 h) : une seule durée, pas un réglage ni un flag —
 *  si on change d'avis, on change CETTE constante (le popup formate la durée
 *  — min ou h — depuis la réponse du background, jamais en dur). */
export const PAUSE_DURATION_MS = 30 * 60 * 1000;

export const PAUSE_KEY = "phishguard.pauseUntil";

/** Valeur storage → échéance (ms epoch), 0 pour tout ce qui n'est pas un
 *  timestamp plausible (clé jamais écrite, storage corrompu). */
export function parsePauseUntil(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export class PauseState {
  private until = 0;

  private constructor(private readonly storage: StorageNamespaceLike | undefined) {}

  /**
   * Charge l'échéance persistée et câble le resync live. À appeler une fois à
   * l'init du background (comme UserAllowlist.load) ; ensuite `pausedUntil()`
   * est synchrone et correct.
   */
  static async load(storage: StorageNamespaceLike | undefined = getStorage()): Promise<PauseState> {
    const self = new PauseState(storage);
    if (storage) {
      const raw = await storage.local.get(PAUSE_KEY);
      self.until = parsePauseUntil(raw[PAUSE_KEY]);
      storage.onChanged.addListener((changes, area) => {
        if (area !== "local" || !(PAUSE_KEY in changes)) return;
        self.until = parsePauseUntil(changes[PAUSE_KEY]?.newValue);
      });
    }
    return self;
  }

  /** Échéance de la pause (ms epoch), 0 si inactive OU expirée — l'expiration
   *  EST la reprise, aucun nettoyage requis (le timestamp périmé est inerte). */
  pausedUntil(now = Date.now()): number {
    return this.until > now ? this.until : 0;
  }

  /** (Re)démarre une pause de PAUSE_DURATION_MS. Renvoie la nouvelle échéance. */
  async pause(now = Date.now()): Promise<number> {
    this.until = now + PAUSE_DURATION_MS;
    await this.persist();
    return this.until;
  }

  /** Reprise anticipée (le même bouton du popup). */
  async resume(): Promise<void> {
    if (this.until === 0) return;
    this.until = 0;
    await this.persist();
  }

  private async persist(): Promise<void> {
    if (!this.storage) return; // pas de storage navigateur (Node/tests) : mémoire seule
    await this.storage.local.set({ [PAUSE_KEY]: this.until });
  }
}
