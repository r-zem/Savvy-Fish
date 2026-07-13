import type { Severity } from "../../core/types.js";
import { getStorage, type StorageNamespaceLike } from "./user-allowlist.js";

// Câblage du réglage de sévérité (popup, sous-vue Paramètres) vers le moteur.
// Le popup ÉCRIT `phishguard.severity` directement dans storage.local (il ne
// transite pas par le background — cf. CLAUDE.md tâche 7) ; le background
// OBSERVE : lecture initiale à l'init puis storage.onChanged, même pattern que
// UserAllowlist. Sur MV3 un changement de storage réveille le worker, dont
// l'init relit la valeur — l'état du contrôleur reste perdable sans danger.
//
// Sans storage (Node, banc, tests unitaires) : applique "medium", le défaut
// calibré — flux et chiffres strictement identiques à avant la feature.

export const SEVERITY_KEY = "phishguard.severity";

const SEVERITIES: readonly Severity[] = ["low", "medium", "high"];

/** Valeur storage → mode, avec repli sur le défaut calibré pour toute valeur
 *  absente/inconnue (clé jamais écrite, storage corrompu, version future). */
export function parseSeverity(value: unknown): Severity {
  return SEVERITIES.includes(value as Severity) ? (value as Severity) : "medium";
}

/**
 * Applique la sévérité persistée puis re-applique à chaque changement. À
 * appeler une fois à l'init du background, APRÈS construction du contrôleur et
 * AVANT de le déclarer prêt (la première navigation voit le bon mode).
 */
export async function initSeverity(
  apply: (severity: Severity) => void,
  storage: StorageNamespaceLike | undefined = getStorage(),
): Promise<void> {
  if (!storage) {
    apply("medium");
    return;
  }
  const raw = await storage.local.get(SEVERITY_KEY);
  apply(parseSeverity(raw[SEVERITY_KEY]));
  storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(SEVERITY_KEY in changes)) return;
    apply(parseSeverity(changes[SEVERITY_KEY]?.newValue));
  });
}
