// SHA-256 via the Web Crypto API, available in both modern Node (globalThis
// .crypto) and browsers, so the client and the builder hash identically.
// Node 18 ne met pas crypto en global sans --experimental-global-webcrypto ;
// on importe le webcrypto de node:crypto comme fallback.

const enc = new TextEncoder();

async function getSubtle(): Promise<SubtleCrypto> {
  if (typeof globalThis.crypto !== "undefined") return globalThis.crypto.subtle;
  const { webcrypto } = await import("node:crypto");
  return (webcrypto as unknown as Crypto).subtle;
}

export async function sha256hex(s: string): Promise<string> {
  const subtle = await getSubtle();
  const buf = await subtle.digest("SHA-256", enc.encode(s));
  const bytes = new Uint8Array(buf);
  let hex = "";
  for (const b of bytes) hex += b.toString(16).padStart(2, "0");
  return hex;
}

export function prefixOf(hashHex: string, prefixBytes: number): string {
  return hashHex.slice(0, prefixBytes * 2);
}
