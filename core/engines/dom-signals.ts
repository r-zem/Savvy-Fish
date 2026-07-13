import { parse } from "tldts";
import type { NormalizedTarget, Signal } from "../types.js";
import { PROTECTED_BRANDS, isKnownLegitDomain } from "../brands.js";
import { fold } from "../skeleton.js";

/**
 * Signaux DOM corroboratifs (2026-07-13, suggestion #1). Tous les autres
 * moteurs jugent l'ADRESSE ; celui-ci juge la PAGE — deux faits structurels,
 * purement locaux, relevés par le content script (ui/banner.js) :
 *
 *   - formulaire de mot de passe dont l'`action` poste vers un AUTRE
 *     registrable : le schéma du kit posé sur un site compromis (les
 *     identifiants partent vers le collecteur de l'attaquant). Quasi
 *     inexistant en légitime — le SSO redirige, il ne poste pas les mots de
 *     passe cross-domaine ;
 *   - `<title>` mentionnant une marque protégée (brands.ts) sur un domaine
 *     sans lien : la page se réclame de PayPal, l'adresse dit autre chose.
 *     Sévérité volontairement modeste : les titres légitimes citent des
 *     marques (articles, comparateurs) — c'est un renfort, pas une preuve.
 *
 * PAS un Engine de buildEngines : à l'instant de la navigation le DOM n'existe
 * pas encore. Le flux est asynchrone — verdict d'abord, faits ensuite : le
 * background n'arme la collecte (TabState.wantDomFacts) que si le verdict a
 * DÉJÀ passé la porte privacy (score ≥ gate, non bloqué, non allowlisté, non
 * familier — P3 ne produit jamais de suspicion), puis corrobore le verdict en
 * place (corroborate, noisy-OR monotone). La navigation ordinaire n'est donc
 * JAMAIS sondée : mêmes garanties FP/CPU que le moteur cert, et le banc offline
 * est intact par construction (aucun DOM dans le corpus — validation par usage
 * réel, comme le cert).
 *
 * Barème (sévérité × poids ; caution 0.4 / block 0.75 / gate 0.35) :
 *   formulaire mdp étranger   0.70 × 0.80 = 0.56    caution seul (théorique)
 *   marque dans le titre      0.50 × 0.80 = 0.40    caution seul (théorique)
 *   les deux (indépendants)   1-(0.44×0.60) = 0.736 < 0.75 : JAMAIS block seuls
 * Promotions réelles (le signal ne tourne qu'avec un prior ≥ 0.35) :
 *   caution 0.48 + formulaire → 0.771 block ; + titre seul → 0.688 caution ;
 *   porte 0.36 + formulaire → 0.718 caution. Contrairement à url-lure (indices
 * corrélés → un seul signal), le titre et le formulaire sont deux observations
 * indépendantes : les deux peuvent être émis.
 *
 * GARDES anti-FP : registrable cible known-legit → silence total ; action vers
 * le MÊME registrable (SSO interne, sous-domaine d'auth) → ignorée ; action
 * vers un domaine known-legit (formulaire de paiement Stripe/PayPal : les kits
 * postent vers LEUR collecteur, jamais vers la marque) → ignorée ; match de
 * marque au mot entier sur le titre FOLDÉ (skeleton.ts : « PayPa1 » compte,
 * « Applebee's » non).
 */

/** Nom d'engine porté par les signaux (filtre d'idempotence côté contrôleur). */
export const DOM_SIGNALS_ENGINE = "dom-signals";

/** Bornes défensives : le DOM est un territoire adverse, le message aussi. */
const MAX_TITLE_CHARS = 300;
const MAX_FORM_ACTIONS = 8;
const MAX_ACTION_CHARS = 2048;

/** Les deux faits que ui/banner.js relève quand le background le demande. */
export interface DomFacts {
  /** document.title (tronqué à la collecte ET au nettoyage). */
  title: string;
  /** URLs absolues résolues des `action` de <form> contenant un champ password. */
  passwordFormActions: string[];
}

/**
 * Nettoie le payload du message `phishguard:dom-facts` (contenu non typé venu
 * d'un content script sur une page adverse) : formes inattendues rejetées,
 * bornes appliquées. null = rien d'exploitable.
 */
export function sanitizeDomFacts(raw: unknown): DomFacts | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const title = typeof o.title === "string" ? o.title.slice(0, MAX_TITLE_CHARS) : "";
  const actions: string[] = [];
  if (Array.isArray(o.passwordFormActions)) {
    for (const a of o.passwordFormActions) {
      if (actions.length >= MAX_FORM_ACTIONS) break;
      if (typeof a === "string" && a.length > 0 && a.length <= MAX_ACTION_CHARS) actions.push(a);
    }
  }
  if (!title && actions.length === 0) return null;
  return { title, passwordFormActions: actions };
}

/** Interprète les faits DOM pour la page `target`. Pur et synchrone. */
export function scoreDomSignals(target: NormalizedTarget, facts: DomFacts): Signal[] {
  // Même garde que les moteurs de suspicion : jamais de doute sur un domaine
  // de marque connu (ses formulaires et ses titres sont son affaire).
  if (isKnownLegitDomain(target.registrableDomain)) return [];

  const signals: Signal[] = [];
  const form = matchForeignPasswordForm(target.registrableDomain, facts.passwordFormActions);
  if (form) signals.push(form);
  const brand = matchBrandTitle(facts.title);
  if (brand) signals.push(brand);
  return signals;
}

function matchForeignPasswordForm(registrable: string, actions: string[]): Signal | null {
  for (const action of actions) {
    if (!/^https?:\/\//i.test(action)) continue; // résolu à la collecte ; prudence
    const dest = parse(action).domain;
    if (!dest || dest === registrable) continue; // poster chez soi = normal
    // Poster vers la marque elle-même (checkout Stripe/PayPal embarqué) n'est
    // pas le schéma d'un kit : lui poste vers SON collecteur.
    if (isKnownLegitDomain(dest)) continue;
    return {
      engine: DOM_SIGNALS_ENGINE,
      kind: "dom.password_form_foreign",
      severity: 0.7,
      weight: 0.8,
      detail: `Un formulaire de mot de passe envoie les identifiants vers ${dest}`,
    };
  }
  return null;
}

function matchBrandTitle(title: string): Signal | null {
  if (!title) return null;
  const folded = fold(title);
  for (const brand of PROTECTED_BRANDS) {
    if (containsWord(folded, brand.skeleton)) {
      return {
        engine: DOM_SIGNALS_ENGINE,
        kind: "dom.brand_title",
        severity: 0.5,
        weight: 0.8,
        detail: `Le titre de la page mentionne « ${brand.keyword} » alors que le site n'est pas lié à cette marque`,
      };
    }
  }
  return null;
}

/**
 * Occurrence de `needle` dans `haystack` bornée par des non-lettres. Les deux
 * chaînes sont déjà foldées (minuscules, chiffres-leurres repliés en lettres) :
 * « paypal-login » matche paypal, « applebee » ne matche pas apple. Les marques
 * multi-mots (« wells fargo ») matchent telles quelles — le titre, contrairement
 * au hostname, garde ses espaces.
 */
function containsWord(haystack: string, needle: string): boolean {
  for (let from = 0; ; ) {
    const i = haystack.indexOf(needle, from);
    if (i === -1) return false;
    const before = i > 0 ? haystack.charCodeAt(i - 1) : 0;
    const after = i + needle.length < haystack.length ? haystack.charCodeAt(i + needle.length) : 0;
    if (!isAsciiLetter(before) && !isAsciiLetter(after)) return true;
    from = i + 1;
  }
}

function isAsciiLetter(code: number): boolean {
  return code >= 97 && code <= 122; // a-z (post-fold, tout est minuscule)
}
