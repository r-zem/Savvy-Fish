// Character encoding for the hybrid CNN model (Phase 4b).
//
// This is the SINGLE conceptual source of truth for how a URL becomes the
// integer sequence the CNN reads. It is mirrored byte-for-byte in Python
// (train/char_encoding.py) so the encoding used at TRAINING (PyTorch) and at
// INFERENCE (this file, in the browser / eval) is identical. test/cnn-encoding
// .test.ts proves the two implementations agree on control URLs — the same kind
// of guard we have for TreeModel vs LightGBM. If you change ANYTHING here
// (vocab, order, length, lowercasing, padding), change the Python mirror in the
// same commit and regenerate the reference vectors, or the model is silently
// wrong.
//
// Design choices that matter for the anti-skew contract:
//   - ASCII-only lowercasing. We do NOT use String.prototype.toLowerCase(),
//     because its Unicode casefolding can diverge from Python's str.lower()
//     (locale-specific letters, ß, Turkish dotless i, ...). URLs in the corpus
//     are ASCII (IDN appears as `xn--` punycode), so an explicit A-Z -> a-z map
//     is both sufficient and identical on both sides.
//   - Fixed vocabulary of the RFC 3986 URL characters plus '%'. Anything else
//     (raw Unicode, control chars, spaces) maps to UNK.
//   - Fixed length L: truncate from the END (keep the first L chars) so the
//     hostname — which sits at the front of the URL — is always retained, then
//     right-pad with PAD.

/** Reserved index 0: padding (positions past the URL's end, or absent input). */
export const PAD_INDEX = 0;
/** Reserved index 1: any character outside CHAR_VOCAB. */
export const UNK_INDEX = 1;

// Fixed, ordered character vocabulary. The index of a character is its position
// in this string + 2 (indices 0 and 1 are reserved above). NEVER reorder or
// insert in the middle — that would remap every embedding row.
//   a-z (26) | 0-9 (10) | unreserved punct -._~ (4)
//   | gen-delims :/?#[]@ (7) | sub-delims !$&'()*+,;= (11) | percent % (1)  = 59
export const CHAR_VOCAB =
  "abcdefghijklmnopqrstuvwxyz" +
  "0123456789" +
  "-._~" +
  ":/?#[]@" +
  "!$&'()*+,;=" +
  "%";

/** Total number of embedding rows: PAD + UNK + every vocab character. */
export const VOCAB_SIZE = CHAR_VOCAB.length + 2; // 61

/** Fixed input sequence length. See the length-distribution note in CLAUDE.md. */
export const MAX_URL_LEN = 128;

// char -> index, built once from CHAR_VOCAB.
const CHAR_TO_INDEX: ReadonlyMap<string, number> = (() => {
  const m = new Map<string, number>();
  for (let i = 0; i < CHAR_VOCAB.length; i++) m.set(CHAR_VOCAB[i]!, i + 2);
  return m;
})();

/** ASCII-only lowercase of a single character (A-Z -> a-z, others unchanged). */
function asciiLowerChar(ch: string): string {
  const c = ch.charCodeAt(0);
  return c >= 65 && c <= 90 ? String.fromCharCode(c + 32) : ch;
}

/**
 * Encode a URL into a fixed-length array of vocabulary indices.
 *
 * @param url  the raw URL (NormalizedTarget.rawUrl at inference; the corpus URL
 *             at training).
 * @param len  sequence length (defaults to MAX_URL_LEN). Truncates to the first
 *             `len` characters and right-pads with PAD_INDEX.
 * @returns    a number[] of length `len`, each entry in [0, VOCAB_SIZE).
 */
export function encodeUrl(url: string, len: number = MAX_URL_LEN): number[] {
  const out = new Array<number>(len).fill(PAD_INDEX);
  const n = Math.min(url.length, len);
  for (let i = 0; i < n; i++) {
    const ch = asciiLowerChar(url[i]!);
    out[i] = CHAR_TO_INDEX.get(ch) ?? UNK_INDEX;
  }
  return out;
}
