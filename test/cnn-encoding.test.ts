import { describe, it, expect } from "vitest";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  encodeUrl,
  CHAR_VOCAB,
  VOCAB_SIZE,
  MAX_URL_LEN,
  PAD_INDEX,
  UNK_INDEX,
} from "../core/ml/char-encoding.js";

const ART = join(dirname(fileURLToPath(import.meta.url)), "..", "train", "artifacts");

describe("char encoding — invariants", () => {
  it("has the expected fixed shape", () => {
    expect(CHAR_VOCAB).toHaveLength(59);
    expect(VOCAB_SIZE).toBe(61);
    expect(PAD_INDEX).toBe(0);
    expect(UNK_INDEX).toBe(1);
  });

  it("produces a vector of length L, every index in range", () => {
    const v = encodeUrl("https://paypal.com");
    expect(v).toHaveLength(MAX_URL_LEN);
    for (const x of v) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(VOCAB_SIZE);
    }
  });

  it("lowercases ASCII only (uppercase URL encodes like its lowercase)", () => {
    expect(encodeUrl("HTTPS://PayPal.COM")).toEqual(encodeUrl("https://paypal.com"));
  });

  it("maps out-of-vocab characters to UNK and keeps position", () => {
    // space and 'ä' are not in the vocab -> UNK; the 'b' after them is real.
    const v = encodeUrl("a b");
    expect(v[0]).toBe(CHAR_VOCAB.indexOf("a") + 2);
    expect(v[1]).toBe(UNK_INDEX); // space
    expect(v[2]).toBe(CHAR_VOCAB.indexOf("b") + 2);
    expect(v[3]).toBe(PAD_INDEX); // past the end
  });

  it("right-pads short input with PAD", () => {
    const v = encodeUrl("ab");
    expect(v[2]).toBe(PAD_INDEX);
    expect(v[MAX_URL_LEN - 1]).toBe(PAD_INDEX);
  });

  it("truncates to the first L characters (keeps the front / hostname)", () => {
    const long = "https://" + "z".repeat(300) + ".com";
    const v = encodeUrl(long);
    expect(v).toHaveLength(MAX_URL_LEN);
    // last slot is a real (truncated) character, not padding
    expect(v[MAX_URL_LEN - 1]).not.toBe(PAD_INDEX);
    // matches encoding the same prefix
    expect(v).toEqual(encodeUrl(long.slice(0, MAX_URL_LEN)));
  });
});

// The decisive guard: the TS encoder must produce EXACTLY what the Python mirror
// (train/char_encoding.py) produced. Same role as the TreeModel-vs-LightGBM
// parity test — if these diverge, the CNN is trained on one encoding and served
// another, and is silently wrong. Regenerate with `python3 train/char_encoding.py`.
describe("char encoding — TS == Python (cross-language parity)", () => {
  const refPath = join(ART, "cnn_check_encoding.json");
  const ready = existsSync(refPath);

  it.runIf(ready)("matches the Python reference vectors byte-for-byte", () => {
    const ref = JSON.parse(readFileSync(refPath, "utf8")) as {
      vocab: string;
      vocab_size: number;
      max_url_len: number;
      pad_index: number;
      unk_index: number;
      vectors: { url: string; indices: number[] }[];
    };
    // The constants themselves must agree first.
    expect(ref.vocab).toBe(CHAR_VOCAB);
    expect(ref.vocab_size).toBe(VOCAB_SIZE);
    expect(ref.max_url_len).toBe(MAX_URL_LEN);
    expect(ref.pad_index).toBe(PAD_INDEX);
    expect(ref.unk_index).toBe(UNK_INDEX);
    // Then every control URL must encode identically.
    for (const { url, indices } of ref.vectors) {
      expect(encodeUrl(url, ref.max_url_len)).toEqual(indices);
    }
  });
});
