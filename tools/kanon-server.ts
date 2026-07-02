// Reference confirmation backend for k-anonymity. Serves the bucket DB built by
// tools/build-kanon.ts. This is a REAL server — point HttpConfirmer at it:
//
//   PORT=8787 npx tsx tools/kanon-server.ts
//   # then, in the client: new HttpConfirmer("http://localhost:8787")
//
// Contract:  GET /v1/hashes?prefix=<hex>  ->  { prefix, hashes: string[] }
//
// A production server would add rate limiting, caching/CDN, and would log only
// prefixes (never reconstruct full URLs).

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 8787;

const db = JSON.parse(readFileSync(join(ROOT, "dist", "kanon", "buckets.json"), "utf8")) as {
  prefixBytes: number;
  buckets: Record<string, string[]>;
};

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
  if (req.method === "GET" && url.pathname === "/v1/hashes") {
    const prefix = (url.searchParams.get("prefix") ?? "").toLowerCase();
    const hashes = db.buckets[prefix] ?? [];
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ prefix, hashes }));
    // Note: only the prefix is ever seen here, never the visited URL.
    return;
  }
  res.writeHead(404).end();
});

server.listen(PORT, () => {
  console.log(`  k-anonymity server on http://localhost:${PORT}  (prefixBytes=${db.prefixBytes})`);
  console.log(`  try: curl 'http://localhost:${PORT}/v1/hashes?prefix=${Object.keys(db.buckets)[0] ?? "00000000"}'`);
});
