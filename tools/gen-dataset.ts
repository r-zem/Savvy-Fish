// A small dnstwist-style generator: from a brand list it derives labeled squat
// domains (positives) and emits legit domains (negatives). This bootstraps a
// dataset offline; in production you REPLACE/AUGMENT this with real corpora —
// train/data/phishing.txt for positives, the Tranco top list for negatives — by
// dropping files in train/data/ (see train/README.md).
//
//   npx tsx tools/gen-dataset.ts > train/data/dataset.jsonl

import { PROTECTED_BRANDS } from "../core/brands.js";

const AFFIXES = ["login", "secure", "account", "verify", "signin", "update", "billing", "support"];
const LURES = ["prize", "winner", "free", "gift", "reward", "bonus"];
const TLDS = ["com", "net", "info", "xyz", "online", "co", "shop", "live"];

const HOMOGLYPH: Record<string, string> = { o: "0", l: "1", i: "1", e: "3", a: "4", s: "5", g: "9" };

function pick<T>(a: T[], r: () => number): T {
  return a[Math.floor(r() * a.length)]!;
}

// Deterministic PRNG so the dataset is reproducible.
function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = t;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function emit(url: string, label: 0 | 1): void {
  process.stdout.write(JSON.stringify({ url, label }) + "\n");
}

function swapAdjacent(s: string, r: () => number): string {
  if (s.length < 3) return s;
  const i = 1 + Math.floor(r() * (s.length - 2));
  return s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2);
}
function deleteChar(s: string, r: () => number): string {
  const i = Math.floor(r() * s.length);
  return s.slice(0, i) + s.slice(i + 1);
}
function doubleChar(s: string, r: () => number): string {
  const i = Math.floor(r() * s.length);
  return s.slice(0, i + 1) + s[i] + s.slice(i + 1);
}
function homoglyph(s: string, r: () => number): string {
  return [...s].map((c) => (HOMOGLYPH[c] && r() < 0.5 ? HOMOGLYPH[c] : c)).join("");
}

function legitWords(): string[] {
  return [
    "garden", "orchard", "tours", "books", "coffee", "studio", "design", "market",
    "clinic", "school", "travel", "kitchen", "fitness", "media", "works", "labs",
    "consulting", "partners", "solutions", "energy", "motors", "estate", "bakery",
  ];
}

function main(): void {
  const r = mulberry32(20260627);
  const brands = PROTECTED_BRANDS.map((b) => b.keyword);

  // --- positives: squats derived from brands ---
  for (const brand of brands) {
    for (let i = 0; i < 60; i++) {
      const tld = pick(TLDS, r);
      const mode = Math.floor(r() * 6);
      let label: string;
      if (mode === 0) label = `${brand}-${pick(AFFIXES, r)}`;
      else if (mode === 1) label = `${pick(AFFIXES, r)}-${brand}`;
      else if (mode === 2) label = `${brand}-${pick(LURES, r)}-${pick(LURES, r)}`;
      else if (mode === 3) label = swapAdjacent(brand, r);
      else if (mode === 4) label = doubleChar(deleteChar(brand, r), r); // edit dist ~2
      else label = homoglyph(brand, r);
      emit(`https://${label}.${tld}/`, 1);
    }
  }

  // legit brand-owned domains MUST be in the negatives, or the model has never
  // seen the exact brand domain and may misjudge it.
  for (const b of PROTECTED_BRANDS) {
    for (const d of b.legit) {
      emit(`https://${d}/`, 0);
      emit(`https://www.${d}/`, 0);
      emit(`https://accounts.${d}/login`, 0);
      emit(`https://support.${d}/`, 0);
    }
  }

  // --- negatives: plausible legit domains ---
  const words = legitWords();
  for (let i = 0; i < brands.length * 60; i++) {
    const tld = pick(TLDS, r);
    const n = 1 + Math.floor(r() * 2);
    const parts: string[] = [];
    for (let j = 0; j <= n; j++) parts.push(pick(words, r));
    // occasionally include a brand word benignly (e.g. apple-orchard)
    if (r() < 0.08) parts.splice(1, 0, pick(brands, r));
    emit(`https://${[...new Set(parts)].join("-")}.${tld}/`, 0);
  }
}

main();
