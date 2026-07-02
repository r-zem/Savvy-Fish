// A Confirmer answers "give me the full known-bad hashes whose prefix is X".
// The client only ever sends a short prefix shared by a huge anonymity set of
// URLs, so the backend can't tell which URL you have (k-anonymity).

export interface Confirmer {
  /** Does calling confirm() send anything off-device? */
  readonly mayLeakData: boolean;
  confirm(prefix: string): Promise<string[]>;
}

/** Offline confirmer (eval / browser fallback): the bucket map is shipped/local. */
export class LocalConfirmer implements Confirmer {
  readonly mayLeakData = false;
  constructor(private readonly buckets: Record<string, string[]>) {}
  async confirm(prefix: string): Promise<string[]> {
    return this.buckets[prefix] ?? [];
  }
}

/**
 * Real backend confirmer. Sends only the prefix to the confirmation server and
 * gets back the bucket of full hashes. This is the production wiring — point
 * `baseUrl` at your server (or the bundled tools/kanon-server.ts).
 *
 * Endpoint contract:  GET {baseUrl}/v1/hashes?prefix=<hex>  ->  { hashes: string[] }
 */
export class HttpConfirmer implements Confirmer {
  readonly mayLeakData = true;
  constructor(private readonly baseUrl: string) {}
  async confirm(prefix: string): Promise<string[]> {
    try {
      const res = await fetch(`${this.baseUrl}/v1/hashes?prefix=${encodeURIComponent(prefix)}`, {
        headers: { accept: "application/json" },
      });
      if (!res.ok) return [];
      const json = (await res.json()) as { hashes?: unknown };
      return Array.isArray(json.hashes) ? (json.hashes as string[]) : [];
    } catch {
      return [];
    }
  }
}
