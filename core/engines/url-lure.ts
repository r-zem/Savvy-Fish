import { parse } from "tldts";
import type { Engine, NormalizedTarget, Signal } from "../types.js";
import { isKnownLegitDomain } from "../brands.js";

/**
 * Moteur déterministe « leurres d'URL » (2026-07-13). Des règles explicables sur
 * la STRUCTURE de l'adresse — pas son vocabulaire (ça, c'est le ML) :
 *
 *   - userinfo `@` : dans `https://google.com@evil.tld`, tout ce qui précède
 *     l'arobase est décoratif pour le navigateur mais c'est ce que la victime
 *     lit. Si cette partie a la FORME d'un domaine (suffixe ICANN réel), la
 *     tromperie est délibérée → niveau block seul ; sinon caution (de simples
 *     identifiants dans l'URL restent une navigation anormale) — sauf hôte
 *     local/privé (basic auth sur un NAS ou un routeur : silence).
 *   - IP littérale : un site grand public ne se visite pas par son IP. Forme
 *     OBFUSQUÉE (hex/octal/entier — le parseur WHATWG la normalise, on compare
 *     au texte brut de l'URL) → quasi-block ; IP publique nue → caution ; IP
 *     privée/loopback/CGNAT → SILENCE (routeurs, intranet, dev).
 *   - redirection embarquée : un paramètre de query portant une URL absolue vers
 *     un AUTRE registrable (open redirect, cible affichée pour rassurer). Très
 *     courant aussi en légitime (SSO, partage) → jamais suffisant seul : 0.36
 *     ouvre la porte privacy et corrobore ; vers un domaine de marque connue
 *     (`brands.legit`) le leurre est explicite → caution.
 *   - port exotique : http(s) hors port par défaut → corroboratif pur (0.28,
 *     sous la porte) ; silencieux sur les hôtes locaux (dev, routeurs).
 *
 * Plusieurs de ces traits nourrissent déjà le ML en features ; en règles
 * déterministes ils gagnent une *reason* UI lisible (« l'adresse contient une
 * redirection déguisée ») — plus convaincant qu'un percentile. 100 % local
 * (mayLeakData=false), moteur de SUSPICION (bypassable, sauté par P3/allowlist),
 * un SEUL signal émis (le plus fort) : les indices sont corrélés entre eux,
 * les cumuler biaiserait le noisy-OR — même discipline que lookalike.ts.
 *
 * Barème (sévérité × poids = contribution ; caution 0.4 / block 0.75 / gate 0.35) :
 *   userinfo forme-domaine   0.90 × 0.85 = 0.765   block seul
 *   IP obfusquée             0.85 × 0.85 = 0.7225  caution seul, block corroboré
 *   IP publique nue          0.60 × 0.80 = 0.48    caution seul
 *   redirection vers marque  0.60 × 0.80 = 0.48    caution seul
 *   userinfo simple          0.55 × 0.80 = 0.44    caution seul
 *   redirection générique    0.45 × 0.80 = 0.36    silencieux, ouvre la porte
 *   port exotique            0.40 × 0.70 = 0.28    corroboratif pur
 */

interface Match {
  severity: number;
  weight: number;
  kind: string;
  detail: string;
}

const NONE: Match = { severity: 0, weight: 0, kind: "", detail: "" };

/** Borne le parcours des paramètres de query (URLs adverses interminables). */
const MAX_QUERY_PARAMS = 32;

export class UrlLureEngine implements Engine {
  readonly name = "url-lure";
  readonly mayLeakData = false;
  readonly bypassableByAllowlist = true; // suspicion engine: user can silence it

  async analyze(target: NormalizedTarget): Promise<Signal[]> {
    // Même garde que les autres moteurs de suspicion : jamais de doute sur un
    // domaine de marque connu (un port ou un redirect chez lui est son affaire).
    if (isKnownLegitDomain(target.registrableDomain)) return [];

    const url = parseNavigationUrl(target.rawUrl);
    if (!url) return [];
    if (url.protocol !== "https:" && url.protocol !== "http:") return [];

    let best = NONE;
    const keep = (m: Match) => {
      if (m.severity * m.weight > best.severity * best.weight) best = m;
    };
    keep(matchUserinfo(url));
    keep(matchIpHost(target.rawUrl, url));
    keep(matchEmbeddedRedirect(url, target.registrableDomain));
    keep(matchExoticPort(url));

    if (best.severity === 0) return [];
    return [
      {
        engine: this.name,
        kind: best.kind,
        severity: best.severity,
        weight: best.weight,
        detail: best.detail,
      },
    ];
  }
}

/** Miroir de la tolérance de normalize.ts : un hostname nu (banc) reste analysable. */
function parseNavigationUrl(rawUrl: string): URL | null {
  let s = rawUrl;
  if (!/^[a-z]+:\/\//i.test(s)) s = "http://" + s;
  try {
    return new URL(s);
  } catch {
    return null;
  }
}

function matchUserinfo(url: URL): Match {
  if (!url.username && !url.password) return NONE;

  let userinfo = url.username;
  try {
    userinfo = decodeURIComponent(url.username);
  } catch {
    /* forme brute conservée */
  }
  // Forme e-mail (`john.doe%40mail.com`) : c'est la queue après le dernier @
  // qui ressemble à un domaine.
  const tail = userinfo.split("@").pop() ?? "";
  const parsed = parse(tail);
  if (parsed.domain !== null && parsed.isIcann === true) {
    return {
      severity: 0.9,
      weight: 0.85,
      kind: "lure.userinfo",
      detail: `L'adresse affiche « ${userinfo} » avant l'arobase mais mène réellement vers ${url.hostname}`,
    };
  }
  // Basic auth locale (NAS, routeur, intranet) : usage réel, pas un leurre.
  if (isLocalHost(url.hostname)) return NONE;
  return {
    severity: 0.55,
    weight: 0.8,
    kind: "lure.userinfo",
    detail: "L'adresse contient des identifiants avant « @ », une technique qui sert à déguiser la destination réelle",
  };
}

const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

function matchIpHost(rawUrl: string, url: URL): Match {
  const host = url.hostname;
  if (host.startsWith("[")) {
    // IPv6 — le parseur WHATWG garde les crochets dans hostname.
    if (isPrivateIpv6(host.slice(1, -1))) return NONE;
    return {
      severity: 0.6,
      weight: 0.8,
      kind: "lure.ip_host",
      detail: "Le site n'a pas de nom de domaine, seulement une adresse IP brute",
    };
  }
  if (!IPV4_RE.test(host)) return NONE;
  if (isPrivateIpv4(host)) return NONE;
  // Le parseur WHATWG normalise hex/octal/entier en pointé-décimal : si le
  // texte brut de l'autorité diffère, la forme d'origine était déguisée.
  const raw = rawAuthorityHost(rawUrl);
  if (raw !== null && raw.replace(/\.$/, "").toLowerCase() !== host) {
    return {
      severity: 0.85,
      weight: 0.85,
      kind: "lure.ip_host",
      detail: "L'adresse IP du site est écrite sous une forme déguisée",
    };
  }
  return {
    severity: 0.6,
    weight: 0.8,
    kind: "lure.ip_host",
    detail: "Le site n'a pas de nom de domaine, seulement une adresse IP brute",
  };
}

function matchEmbeddedRedirect(url: URL, registrable: string): Match {
  if (url.search.length <= 1) return NONE;
  let best = NONE;
  let scanned = 0;
  for (const [, value] of url.searchParams) {
    if (++scanned > MAX_QUERY_PARAMS) break;
    const v = value.trim();
    if (!/^https?:\/\//i.test(v)) continue;
    const dest = parse(v).domain;
    if (!dest || dest === registrable) continue;
    if (isKnownLegitDomain(dest)) {
      // L'URL d'un site de confiance embarquée dans l'adresse d'un site
      // inconnu : le leurre est explicite.
      return {
        severity: 0.6,
        weight: 0.8,
        kind: "lure.redirect",
        detail: `L'adresse embarque une redirection vers ${dest}`,
      };
    }
    if (best.severity === 0) {
      best = {
        severity: 0.45,
        weight: 0.8,
        kind: "lure.redirect",
        detail: `L'adresse embarque une redirection vers ${dest}`,
      };
    }
  }
  return best;
}

function matchExoticPort(url: URL): Match {
  if (url.port === "") return NONE; // vide = port par défaut du schéma
  if (isLocalHost(url.hostname)) return NONE; // dev, routeurs, intranet
  return {
    severity: 0.4,
    weight: 0.7,
    kind: "lure.port",
    detail: `Port de connexion inhabituel (${url.port})`,
  };
}

/** Hôte local/privé/intranet : hors périmètre des leurres faibles (userinfo simple, port). */
function isLocalHost(hostname: string): boolean {
  if (hostname.startsWith("[")) return isPrivateIpv6(hostname.slice(1, -1));
  if (IPV4_RE.test(hostname)) return isPrivateIpv4(hostname);
  if (!hostname.includes(".")) return true; // localhost, intranet, noms machine
  return /\.(local|internal|lan|home)$/.test(hostname);
}

function isPrivateIpv4(ip: string): boolean {
  const p = ip.split(".").map(Number);
  if (p.some((n) => n > 255)) return true; // pas une IPv4 réelle — prudence : silence
  const [a, b] = p as [number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64/10
    (a === 169 && b === 254) || // link-local
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

function isPrivateIpv6(ip: string): boolean {
  const s = ip.toLowerCase();
  return (
    s === "::1" ||
    s === "::" ||
    s.startsWith("fe80:") ||
    s.startsWith("fc") ||
    s.startsWith("fd") ||
    s.startsWith("::ffff:") // IPv4-mapped : forme locale/interne
  );
}

/**
 * Texte brut de l'hôte dans l'autorité de l'URL (avant normalisation WHATWG),
 * pour détecter les IPv4 déguisées. null si inextractible ou IPv6.
 */
function rawAuthorityHost(rawUrl: string): string | null {
  let s = rawUrl;
  if (!/^[a-z]+:\/\//i.test(s)) s = "http://" + s;
  const m = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]*)/.exec(s);
  if (!m) return null;
  let auth = m[1]!;
  const at = auth.lastIndexOf("@");
  if (at !== -1) auth = auth.slice(at + 1);
  if (auth.startsWith("[")) return null;
  const colon = auth.indexOf(":");
  return colon === -1 ? auth : auth.slice(0, colon);
}
