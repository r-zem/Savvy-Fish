// Produces a "skeleton" of a domain label: a canonical Latin form in which
// visually-confusable characters are folded together. Two strings that look
// alike collapse to the same skeleton, which is how we catch homograph and
// visual typo-squats (pаypal -> paypal, paypa1 -> paypal, rncrosoft -> mcrosoft).
//
// Self-contained on purpose: a bundled RFC 3492 punycode decoder (so it works
// in a browser extension without `node:punycode`) + a curated confusable map.
// Phase 4's ML can lean on the full Unicode TR39 table; this curated map covers
// the high-abuse cases with a fraction of the size.

/* ------------------------------------------------------------------ */
/* RFC 3492 punycode decode (validated against Node's builtin)         */
/* ------------------------------------------------------------------ */

const BASE = 36;
const TMIN = 1;
const TMAX = 26;
const SKEW = 38;
const DAMP = 700;
const INITIAL_BIAS = 72;
const INITIAL_N = 128;
const DELIMITER = "-";

function digitToBasic(digit: number): number {
  // 0..25 -> a..z, 26..35 -> 0..9
  return digit + 22 + 75 * (digit < 26 ? 1 : 0);
}
function basicToDigit(cp: number): number {
  if (cp - 48 < 10) return cp - 22; // 0..9
  if (cp - 65 < 26) return cp - 65; // A..Z
  if (cp - 97 < 26) return cp - 97; // a..z
  return BASE;
}
function adapt(delta: number, numPoints: number, firstTime: boolean): number {
  delta = firstTime ? Math.floor(delta / DAMP) : delta >> 1;
  delta += Math.floor(delta / numPoints);
  let k = 0;
  while (delta > ((BASE - TMIN) * TMAX) >> 1) {
    delta = Math.floor(delta / (BASE - TMIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - TMIN + 1) * delta) / (delta + SKEW));
}

/** Decode a single punycode label (without the `xn--` prefix). */
function decodePunycodeLabel(input: string): string {
  const output: number[] = [];
  let n = INITIAL_N;
  let i = 0;
  let bias = INITIAL_BIAS;

  let basic = input.lastIndexOf(DELIMITER);
  if (basic < 0) basic = 0;
  for (let j = 0; j < basic; j++) {
    output.push(input.charCodeAt(j));
  }

  let index = basic > 0 ? basic + 1 : 0;
  while (index < input.length) {
    const oldi = i;
    let w = 1;
    for (let k = BASE; ; k += BASE) {
      if (index >= input.length) throw new RangeError("bad punycode");
      const digit = basicToDigit(input.charCodeAt(index++));
      if (digit >= BASE) throw new RangeError("bad punycode");
      i += digit * w;
      const t = k <= bias ? TMIN : k >= bias + TMAX ? TMAX : k - bias;
      if (digit < t) break;
      w *= BASE - t;
    }
    const out = output.length + 1;
    bias = adapt(i - oldi, out, oldi === 0);
    n += Math.floor(i / out);
    i %= out;
    output.splice(i++, 0, n);
  }
  return String.fromCodePoint(...output);
}

/** Decode every `xn--` label in a hostname to Unicode. */
export function punycodeToUnicode(hostname: string): string {
  return hostname
    .split(".")
    .map((label) =>
      label.startsWith("xn--") ? decodePunycodeLabel(label.slice(4)) : label,
    )
    .join(".");
}

/* ------------------------------------------------------------------ */
/* Confusable folding                                                  */
/* ------------------------------------------------------------------ */

// Cross-script and symbol confusables -> Latin. Curated for the abused set
// (Cyrillic, Greek, a few specials). Extend freely.
const CONFUSABLES: Record<string, string> = {
  // Cyrillic
  а: "a", е: "e", о: "o", р: "p", с: "c", у: "y", х: "x", і: "i",
  ј: "j", ѕ: "s", ԁ: "d", һ: "h", ո: "n", ӏ: "l", ё: "e", в: "b",
  // Greek
  ο: "o", ν: "v", α: "a", ρ: "p", τ: "t", υ: "u", κ: "k", ι: "i",
  // digits / symbols commonly used as letters
  "0": "o", "1": "l", "3": "e", "4": "a", "5": "s", "6": "g",
  "7": "t", "8": "b", "9": "g", "@": "a", $: "s", "!": "i", "|": "l",
};

// Multi-character visual folds, applied before single-char folds.
const MULTI_FOLDS: [RegExp, string][] = [
  [/rn/g, "m"],
  [/vv/g, "w"],
  [/cl/g, "d"],
  [/nn/g, "m"],
];

/**
 * Fold a string to its visual skeleton:
 *   NFKD + strip diacritics -> lowercase -> cross-script map -> multi folds -> single folds.
 */
export function fold(input: string): string {
  let s = input.normalize("NFKD").replace(/\p{Diacritic}/gu, "");
  s = s.toLowerCase();
  s = [...s].map((ch) => CONFUSABLES[ch] ?? ch).join("");
  for (const [re, to] of MULTI_FOLDS) s = s.replace(re, to);
  s = [...s].map((ch) => CONFUSABLES[ch] ?? ch).join("");
  return s;
}

/** Full pipeline for a hostname: decode IDN, then fold. */
export function skeleton(hostname: string): string {
  return fold(punycodeToUnicode(hostname));
}
