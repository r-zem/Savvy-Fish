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

/**
 * Complément DONNÉES au filtre PSL ci-dessus : les hébergeurs qui louent leurs
 * sous-domaines mais MANQUENT à la section privée du PSL (weebly.com,
 * 000webhostapp.com, glitch.me, blogspot.tw…) dominent le phishing « sur
 * registrable populaire » — mesuré : ~19 % du corpus phishing, dont 85 % sur
 * une dizaine d'hébergeurs. Un registrable populaire qui héberge au moins
 * ABUSE_MIN_HOSTS hostnames de phishing dans le feed fourni ne vouche plus pour
 * ses sous-domaines : il est purgé de la liste. Sous le seuil = abus sporadique
 * (site compromis, open redirect — google.com a ~5 hosts dans le feed train) :
 * c'est le travail de la blocklist full-URL, pas d'une exclusion du domaine.
 *
 * Choix du feed = même discipline que la blocklist : l'ÉVAL passe le feed TRAIN
 * seul (un hébergeur jamais vu abusé reste fast-pathé — le banc mesure ce
 * démarrage à froid, et le split groupé y envoie TOUT hébergeur du test) ; la
 * PROD (build-ext) passe le feed complet courant, rafraîchi avec la blocklist.
 */
export const ABUSE_MIN_HOSTS = 10;

export function loadPopularDomains(trancoPath: string, phishingFeedPath?: string): Set<string> | undefined {
  const domains = loadLegitDomains(trancoPath, POPULAR_TOP);
  if (!domains) return undefined;
  for (const d of domains) if (isWildcardHost(d)) domains.delete(d);
  if (phishingFeedPath && existsSync(phishingFeedPath)) {
    const counts = new Map<string, number>();
    for (const line of readFileSync(phishingFeedPath, "utf8").split(/\r?\n/)) {
      const host = line.trim();
      if (!host) continue;
      const reg = getDomain(host, { allowPrivateDomains: true });
      if (!reg || !domains.has(reg)) continue;
      const n = (counts.get(reg) ?? 0) + 1;
      counts.set(reg, n);
      if (n >= ABUSE_MIN_HOSTS) domains.delete(reg);
    }
  }
  return domains;
}
