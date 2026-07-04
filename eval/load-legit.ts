import { readFileSync, existsSync } from "node:fs";
import { getDomain } from "tldts";

/**
 * Charge une liste de domaines enregistrables (un par ligne) et retourne un Set.
 * Utilisé par les outils d'évaluation pour injecter les listes de registrables
 * légitimes dans les moteurs (popularDomains du lookalike, separator-swap).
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

// « Registrable populaire » (dégradation subdomain_brand du lookalike) = Tranco
// top-100k. Même cap côté éval et côté extension (~1,5 Mo embarqués), pour que
// les chiffres du banc reflètent la prod. tranco.txt est trié par rang.
export const POPULAR_TOP = 100_000;

/**
 * Un domaine populaire ne vaut caution/silence que si son propriétaire contrôle
 * ses sous-domaines. Les hébergeurs wildcard listés dans la section PRIVÉE du
 * PSL (webflow.io, blogspot.*, translate.goog…) louent leurs sous-domaines à
 * n'importe qui — mesuré : ils dominent le phishing « dédouané à tort ». On les
 * exclut donc de la liste au chargement. Tout build de la liste embarquée en
 * prod doit appliquer le même filtre.
 */
function isWildcardHost(domain: string): boolean {
  return getDomain(`x.${domain}`, { allowPrivateDomains: true }) === `x.${domain}`;
}

export function loadPopularDomains(trancoPath: string): Set<string> | undefined {
  const domains = loadLegitDomains(trancoPath, POPULAR_TOP);
  if (!domains) return undefined;
  for (const d of domains) if (isWildcardHost(d)) domains.delete(d);
  return domains;
}
