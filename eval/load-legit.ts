import { readFileSync, existsSync } from "node:fs";

/**
 * Charge une liste de domaines enregistrables (un par ligne) et retourne un Set.
 * Utilisé par les outils d'évaluation pour injecter la liste blanche Tranco
 * dans le SeparatorSwapEngine.
 * @param limit - si fourni, ne lit que les N premières entrées (top-N Tranco).
 */
export function loadLegitDomains(path: string, limit?: number): Set<string> | null {
  if (!existsSync(path)) return null;
  const domains = new Set<string>();
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    if (limit !== undefined && domains.size >= limit) break;
    const d = line.trim();
    if (d) domains.add(d);
  }
  return domains;
}
