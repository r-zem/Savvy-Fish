// A Bloom filter whose hash is deterministic and identical in Node (the
// builder) and the browser (the engine), so a filter built server-side tests
// correctly client-side. Membership is purely local: testing a URL never
// touches the network, which is why the blocklist engine has mayLeakData=false.
//
// A Bloom filter has no false negatives (a known-bad URL always matches) but a
// tunable false-positive rate. We size for p=0.1%. The rare false positive is
// the price of zero network calls; the production alternative — a hash-prefix
// database with k-anonymity server confirmation (à la Safe Browsing v4) — trades
// a little privacy for zero false positives and is noted as a future option.

const enc = new TextEncoder();

/** murmur3 x86 32-bit. Operates on UTF-8 bytes for cross-environment determinism. */
function murmur3_32(data: Uint8Array, seed: number): number {
  let h = seed >>> 0;
  const len = data.length;
  const nblocks = len >> 2;
  let i = 0;
  for (let b = 0; b < nblocks; b++) {
    let k =
      (data[i]! | (data[i + 1]! << 8) | (data[i + 2]! << 16) | (data[i + 3]! << 24)) >>> 0;
    i += 4;
    k = Math.imul(k, 0xcc9e2d51) >>> 0;
    k = ((k << 15) | (k >>> 17)) >>> 0;
    k = Math.imul(k, 0x1b873593) >>> 0;
    h ^= k;
    h = ((h << 13) | (h >>> 19)) >>> 0;
    h = (Math.imul(h, 5) + 0xe6546b64) >>> 0;
  }
  let k1 = 0;
  const tail = i;
  switch (len & 3) {
    case 3:
      k1 ^= data[tail + 2]! << 16;
    // falls through
    case 2:
      k1 ^= data[tail + 1]! << 8;
    // falls through
    case 1:
      k1 ^= data[tail]!;
      k1 = Math.imul(k1, 0xcc9e2d51) >>> 0;
      k1 = ((k1 << 15) | (k1 >>> 17)) >>> 0;
      k1 = Math.imul(k1, 0x1b873593) >>> 0;
      h ^= k1;
  }
  h ^= len;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

export interface SerializedBloom {
  m: number;
  k: number;
  b: string; // base64 of the bit array
}

export class BloomFilter {
  readonly m: number;
  readonly k: number;
  private bits: Uint8Array;

  constructor(m: number, k: number, bits?: Uint8Array) {
    this.m = m;
    this.k = k;
    this.bits = bits ?? new Uint8Array(Math.ceil(m / 8));
  }

  /** Size a filter for `n` expected items at false-positive rate `p`. */
  static optimal(n: number, p = 0.001): BloomFilter {
    const safeN = Math.max(1, n);
    let m = Math.ceil(-(safeN * Math.log(p)) / (Math.LN2 * Math.LN2));
    let k = Math.min(16, Math.max(1, Math.round((m / safeN) * Math.LN2)));
    // Floor for small feeds: the optimal formula assumes large n, and a tiny
    // bit array gives a deceptively high false-positive rate in practice.
    m = Math.max(m, 1 << 16);
    m = Math.ceil(m / 8) * 8;
    return new BloomFilter(m, k);
  }

  private positions(key: string): [number, number] {
    const bytes = enc.encode(key);
    const h1 = murmur3_32(bytes, 0x9747b28c);
    let h2 = murmur3_32(bytes, 0x85ebca6b);
    if (h2 === 0) h2 = 1;
    return [h1, h2];
  }

  add(key: string): void {
    const [h1, h2] = this.positions(key);
    for (let i = 0; i < this.k; i++) {
      const pos = ((h1 + Math.imul(i, h2)) >>> 0) % this.m;
      this.bits[pos >> 3]! |= 1 << (pos & 7);
    }
  }

  test(key: string): boolean {
    const [h1, h2] = this.positions(key);
    for (let i = 0; i < this.k; i++) {
      const pos = ((h1 + Math.imul(i, h2)) >>> 0) % this.m;
      if ((this.bits[pos >> 3]! & (1 << (pos & 7))) === 0) return false;
    }
    return true;
  }

  serialize(): SerializedBloom {
    return { m: this.m, k: this.k, b: toBase64(this.bits) };
  }

  static deserialize(s: SerializedBloom): BloomFilter {
    return new BloomFilter(s.m, s.k, fromBase64(s.b));
  }
}

/* portable base64 (Node Buffer or browser btoa/atob) */
function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}
function fromBase64(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(b64, "base64"));
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
