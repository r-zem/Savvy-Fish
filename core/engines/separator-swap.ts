import type { Engine, NormalizedTarget, Signal } from "../types.js";
import { normalize } from "../normalize.js";

/**
 * Préfixes de sous-domaine typiques des attaques separator-swap.
 * L'attaquant colle un label de service devant un domaine volé :
 * `cas-univ-x.fr` pour imiter `cas.univ-x.fr`.
 * Cette liste est le seul point d'ajustement ; compléter au besoin.
 */
export const SUBDOMAIN_PREFIXES = new Set([
  // authentification / accès
  "cas", "sso", "auth", "adfs", "login", "secure", "connect", "idp", "mfa", "oauth",
  // messagerie
  "webmail", "mail", "owa", "outlook",
  // accès distant
  "vpn", "remote", "rdweb", "citrix",
  // portails / intranets
  "portal", "intranet", "extranet", "app", "apps", "ent", "workspace",
  // espaces utilisateur
  "espace", "moncompte", "monespace", "client", "compte", "my", "me", "account", "accounts",
  // générique
  "www", "api",
]);

/**
 * Détecte les domaines « separator-swap » : `cas-tartampion.fr` qui imite
 * `cas.tartampion.fr`. Règle : le label avant le PREMIER tiret doit être un
 * préfixe de sous-domaine connu (SUBDOMAIN_PREFIXES), et le domaine obtenu
 * après avoir remplacé ce tiret par un point doit figurer dans la liste blanche.
 *
 * Conditions cumulatives :
 *  1. Le préfixe (avant le 1er tiret) est dans SUBDOMAIN_PREFIXES.
 *  2. Le domaine enregistrable du résultat swappé est dans la liste blanche complète.
 *  3. L'hôte original (ou son domaine enregistrable) n'est pas lui-même légitime.
 *
 * Zéro fuite réseau, purement local.
 */
export class SeparatorSwapEngine implements Engine {
  readonly name = "separator-swap";
  readonly mayLeakData = false;
  readonly bypassableByAllowlist = true; // suspicion engine: user can silence it

  constructor(private readonly legitDomains: Set<string>) {}

  async analyze(target: NormalizedTarget): Promise<Signal[]> {
    if (!target.hostname.includes("-")) return [];

    // Condition 3 : le site visité ne doit pas être lui-même un domaine légitime connu.
    if (this.legitDomains.has(target.registrableDomain)) return [];
    if (this.legitDomains.has(target.hostname)) return [];

    // Extraire le préfixe (tout avant le premier tiret).
    const dashIdx = target.hostname.indexOf("-");
    const prefix = target.hostname.slice(0, dashIdx);

    // Condition 1 : le préfixe doit être un label de service connu.
    if (!SUBDOMAIN_PREFIXES.has(prefix.toLowerCase())) return [];

    // Construire l'hôte swappé en remplaçant uniquement le premier tiret par un point.
    const reste = target.hostname.slice(dashIdx + 1);
    const transformedHost = `${prefix}.${reste}`;

    let transformedDomain: string;
    try {
      transformedDomain = normalize(`https://${transformedHost}/`).registrableDomain;
    } catch {
      return [];
    }
    if (!transformedDomain) return [];

    // Garde-fou : le résultat doit avoir une structure sous-domaine + domaine enregistrable.
    if (transformedHost === transformedDomain) return [];

    // Condition 2 : le domaine enregistrable swappé doit être dans la liste blanche complète.
    if (!this.legitDomains.has(transformedDomain)) return [];

    return [
      {
        engine: this.name,
        kind: "separator-swap.legit_match",
        severity: 0.85,
        weight: 0.9,
        detail: `« ${target.hostname} » imite « ${transformedHost} » par substitution du tiret en point (${transformedDomain} est un domaine légitime connu)`,
      },
    ];
  }
}
