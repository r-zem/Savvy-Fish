// Format binaire compact de la blocklist k-anonymity — l'artefact CLIENT
// (dist/kanon/kanon.bin), qui remplace la paire prefixes.json + buckets.json
// expédiée dans l'extension (~12 Mo de JSON hex → ~1 Mo de binaire).
//
// Layout (en-tête 12 octets, puis payload) :
//   0..3   magic "PGKN"
//   4      version (1)
//   5      prefixBytes  (longueur du filtre local de préfixes)
//   6      hashBytes    (longueur des hashes tronqués ; >= MIN_HASH_BYTES)
//   7      réservé (0)
//   8..11  count (uint32 little-endian)
//   12..   count hashes de hashBytes octets chacun, triés, dédupliqués
//
// Le tableau trié sert les DEUX étapes du test k-anonymity EN PLACE (recherche
// binaire — pas de Set matérialisé, pas de JSON.parse) : filtre de préfixes via
// `has()`, confirmation exacte via `hashesForPrefix()`. La troncature à 8
// octets garde la proba de FP accidentel à ~2^-64 par clé légitime (arbitrage
// Phase 6, CLAUDE.md) pour ~1/12ᵉ du poids JSON.
//
// Browser-agnostic exprès : encode/parse travaillent sur Uint8Array ; lire le
// fichier (node:fs) ou le fetcher (runtime.getURL) reste au caller, comme dans
// artifacts.ts.

import type { Confirmer } from "./confirmer.js";
import type { PrefixSet } from "./blocklist-kanon.js";

export const KANON_VERSION = 1;
/** Plancher de troncature — aligné sur MIN_CONFIRM_HEX (blocklist-kanon.ts) :
 * en dessous, la « confirmation exacte » ne confirme plus rien. */
export const MIN_HASH_BYTES = 8;

const HEADER_BYTES = 12;
const MAGIC = [0x50, 0x47, 0x4b, 0x4e]; // "PGKN"

function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || /[^0-9a-f]/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes: Uint8Array, start: number, len: number): string {
  let hex = "";
  for (let i = start; i < start + len; i++) hex += bytes[i]!.toString(16).padStart(2, "0");
  return hex;
}

/**
 * Encode l'artefact client depuis des hashes hex (complets ou déjà tronqués,
 * pourvu qu'ils fassent au moins hashBytes) — côté build (tools/build-kanon.ts).
 */
export function encodeKanonBinary(
  hashesHex: Iterable<string>,
  prefixBytes: number,
  hashBytes = MIN_HASH_BYTES,
): Uint8Array {
  if (hashBytes < MIN_HASH_BYTES || hashBytes > 32)
    throw new Error(`encodeKanonBinary: hashBytes=${hashBytes} hors de [${MIN_HASH_BYTES}, 32]`);
  if (prefixBytes < 1 || prefixBytes > hashBytes)
    throw new Error(`encodeKanonBinary: prefixBytes=${prefixBytes} hors de [1, ${hashBytes}]`);

  const truncated = new Set<string>();
  for (const h of hashesHex) {
    const t = h.toLowerCase().slice(0, hashBytes * 2);
    if (t.length !== hashBytes * 2 || /[^0-9a-f]/.test(t))
      throw new Error(`encodeKanonBinary: hash hex invalide « ${h} »`);
    truncated.add(t);
  }
  // Hex minuscule à largeur fixe : le tri lexicographique = l'ordre des octets.
  const sorted = [...truncated].sort();

  const out = new Uint8Array(HEADER_BYTES + sorted.length * hashBytes);
  out.set(MAGIC, 0);
  out[4] = KANON_VERSION;
  out[5] = prefixBytes;
  out[6] = hashBytes;
  new DataView(out.buffer).setUint32(8, sorted.length, true);
  for (let i = 0; i < sorted.length; i++) out.set(hexToBytes(sorted[i]!)!, HEADER_BYTES + i * hashBytes);
  return out;
}

/**
 * Vue interrogeable sur l'artefact binaire. Satisfait PrefixSet (étape 1 du
 * test k-anonymity) ; la confirmation exacte (étape 2) passe par
 * KanonBinaryConfirmer. Une seule copie mémoire : le Uint8Array reçu.
 */
export class KanonBinary implements PrefixSet {
  private constructor(
    private readonly bytes: Uint8Array,
    readonly prefixBytes: number,
    readonly hashBytes: number,
    readonly count: number,
  ) {}

  static parse(bytes: Uint8Array): KanonBinary {
    if (bytes.length < HEADER_BYTES || !MAGIC.every((b, i) => bytes[i] === b))
      throw new Error("kanon.bin: magic « PGKN » absent (artefact corrompu ?)");
    const version = bytes[4]!;
    if (version !== KANON_VERSION) throw new Error(`kanon.bin: version ${version} non supportée`);
    const prefixBytes = bytes[5]!;
    const hashBytes = bytes[6]!;
    if (hashBytes < MIN_HASH_BYTES || hashBytes > 32 || prefixBytes < 1 || prefixBytes > hashBytes)
      throw new Error(`kanon.bin: en-tête invalide (prefixBytes=${prefixBytes}, hashBytes=${hashBytes})`);
    const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true);
    if (bytes.length !== HEADER_BYTES + count * hashBytes)
      throw new Error(`kanon.bin: taille incohérente (${bytes.length} octets pour ${count} entrées)`);
    return new KanonBinary(bytes, prefixBytes, hashBytes, count);
  }

  /** Compare l'entrée i à `target` sur target.length octets (match de préfixe). */
  private compareAt(i: number, target: Uint8Array): number {
    const off = HEADER_BYTES + i * this.hashBytes;
    for (let j = 0; j < target.length; j++) {
      const d = this.bytes[off + j]! - target[j]!;
      if (d !== 0) return d < 0 ? -1 : 1;
    }
    return 0;
  }

  /** Premier index dont l'entrée est >= target. */
  private lowerBound(target: Uint8Array): number {
    let lo = 0;
    let hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.compareAt(mid, target) < 0) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /** Étape 1 — le filtre local de préfixes (PrefixSet). Hex invalide → false. */
  has(prefixHex: string): boolean {
    const target = hexToBytes(prefixHex);
    if (!target || target.length > this.hashBytes) return false;
    const i = this.lowerBound(target);
    return i < this.count && this.compareAt(i, target) === 0;
  }

  /** Étape 2 — les hashes (tronqués à hashBytes, hex) partageant ce préfixe. */
  hashesForPrefix(prefixHex: string): string[] {
    const target = hexToBytes(prefixHex);
    if (!target || target.length > this.hashBytes) return [];
    const out: string[] = [];
    for (let i = this.lowerBound(target); i < this.count && this.compareAt(i, target) === 0; i++) {
      out.push(bytesToHex(this.bytes, HEADER_BYTES + i * this.hashBytes, this.hashBytes));
    }
    return out;
  }
}

/** Confirmer local par recherche binaire dans l'artefact — zéro réseau, zéro FP. */
export class KanonBinaryConfirmer implements Confirmer {
  readonly mayLeakData = false;
  constructor(private readonly bin: KanonBinary) {}
  async confirm(prefix: string): Promise<string[]> {
    return this.bin.hashesForPrefix(prefix);
  }
}
