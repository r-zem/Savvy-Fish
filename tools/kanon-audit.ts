// Audit + cure of an EXISTING k-anonymity artifact (dist/kanon/) for legit
// domains poisoned into it by a bad feed (incident 2026-07-05: whole
// www.google.com banned). Two modes:
//
//   npx tsx tools/kanon-audit.ts [--scan]            # produce the candidate list
//   npx tsx tools/kanon-audit.ts --purge <file>      # remove validated domains
//
// SCAN walks a legitimacy candidate list (Tranco, WELL beyond the old top-10k)
// and reports every domain whose BARE HOST key (apex or www.) is confirmed in
// the artifact — i.e. the whole site is banned. It splits the hits into:
//   - covered by brands.legit  -> already neutralised at RUNTIME (belt-and-
//     suspenders guard) AND rejected at build; informational only;
//   - NOT covered              -> the real cure candidates (purge + escape hatch).
// SCAN never mutates anything — the decision is the user's (no auto-purge).
//
// PURGE rebuilds the 3 artifacts from the AUTHORITATIVE buckets.json minus the
// validated domains' host-nu hashes (kanon.bin re-encoded from the same source,
// so bin ≡ json stays true). It operates on the existing artifact, NOT on feeds
// — safe w.r.t. the "never rebuild without FEED_FILE" caveat (core/kanon/README.md §11).

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join, isAbsolute } from "node:path";
import { KanonBinary, encodeKanonBinary } from "../core/kanon/binary.js";
import { isKnownLegitDomain } from "../core/brands.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const KANON_DIR = join(ROOT, "dist", "kanon");
const TRANCO = process.env.CANDIDATES ?? join(ROOT, "train", "data", "tranco.txt");
const SCAN_LIMIT = process.env.SCAN_LIMIT ? parseInt(process.env.SCAN_LIMIT, 10) : Infinity;

const sha256hex = (s: string): string => createHash("sha256").update(s).digest("hex");

/** The bare-host keys a feed could have poisoned for a registrable domain. */
function hostKeys(registrable: string): string[] {
  return [registrable, `www.${registrable}`];
}

function loadBinary(): KanonBinary {
  const p = join(KANON_DIR, "kanon.bin");
  if (!existsSync(p)) throw new Error(`introuvable : ${p} (lancer build:kanon ?)`);
  return KanonBinary.parse(new Uint8Array(readFileSync(p)));
}

/** True if this bare-host key is exact-confirmed in the artifact. */
function keyInArtifact(bin: KanonBinary, key: string): boolean {
  const full = sha256hex(key);
  const prefix = full.slice(0, bin.prefixBytes * 2);
  if (!bin.has(prefix)) return false;
  return bin.hashesForPrefix(prefix).some((h) => full.startsWith(h));
}

function readCandidates(): string[] {
  if (!existsSync(TRANCO)) throw new Error(`liste de candidats introuvable : ${TRANCO}`);
  const lines = readFileSync(TRANCO, "utf8").split(/\r?\n/);
  const out: string[] = [];
  for (const raw of lines) {
    const l = raw.trim().toLowerCase();
    if (!l || l.startsWith("#")) continue;
    // Tranco rows can be "rank,domain" or bare "domain".
    const domain = l.includes(",") ? l.slice(l.indexOf(",") + 1) : l;
    if (domain) out.push(domain);
    if (out.length >= SCAN_LIMIT) break;
  }
  return out;
}

function scan(): void {
  const bin = loadBinary();
  console.log(`  artefact : ${bin.count} hashes (prefixBytes=${bin.prefixBytes}, hashBytes=${bin.hashBytes})`);
  const candidates = readCandidates();
  console.log(`  candidats : ${candidates.length} domaines (${TRANCO})\n`);

  const covered: { rank: number; domain: string; key: string }[] = [];
  const uncovered: { rank: number; domain: string; key: string }[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const domain = candidates[i]!;
    for (const key of hostKeys(domain)) {
      if (keyInArtifact(bin, key)) {
        (isKnownLegitDomain(domain) ? covered : uncovered).push({ rank: i + 1, domain, key });
      }
    }
    if ((i + 1) % 100000 === 0) process.stderr.write(`  ...scanné ${i + 1}/${candidates.length}\r`);
  }
  process.stderr.write("\r");

  // Rank = Tranco position (lower = more likely a real legit site; the deep tail
  // is mostly phishing gamed into Tranco and should STAY blocked). Rank-ordered.
  console.log(`## Déjà neutralisés au runtime (registrable ∈ brands.legit) — ${covered.length} :`);
  for (const h of covered) console.log(`   #${h.rank}\t${h.key}`);
  console.log(`\n## À VALIDER puis purger (hors brands.legit — site entier banni) — ${uncovered.length} :`);
  for (const h of uncovered) console.log(`   #${h.rank}\t${h.key}`);

  // SAFE-BY-DEFAULT review file: every domain is COMMENTED OUT. The mixed list
  // contains real phishing gamed into Tranco (deep ranks) that must STAY blocked,
  // so a curator UNCOMMENTS only the confirmed-legit domains before --purge acts
  // on them. An accidental `--purge audit-review.txt` therefore removes nothing.
  const seen = new Set<string>();
  const lines = uncovered
    .filter((h) => (seen.has(h.domain) ? false : (seen.add(h.domain), true)))
    .map((h) => `# ${h.domain}\t(rang Tranco #${h.rank})`);
  const header = [
    "# Candidats à purger de la blocklist (audit 2026-07-05).",
    "# Liste MIXTE : haut de Tranco = probables sites légitimes bannis à tort ;",
    "# traîne profonde = phishing gamé dans Tranco, à LAISSER bloqué.",
    "# DÉCOMMENTER (retirer le « # ») uniquement les domaines confirmés légitimes,",
    "# puis : npx tsx tools/kanon-audit.ts --purge <ce fichier>.",
    "# (Synergie tâche 7 : certains méritent brands.legit plutôt qu'une purge.)",
    "",
  ];
  const reviewPath = join(KANON_DIR, "audit-review.txt");
  writeFileSync(reviewPath, header.concat(lines).join("\n") + "\n");
  console.log(`\n  -> ${seen.size} domaine(s) candidat(s) — revue écrite (tous COMMENTÉS) dans ${reviewPath}`);
  console.log(`     Décommenter les légitimes confirmés, PUIS : npx tsx tools/kanon-audit.ts --purge ${reviewPath}`);
}

interface Buckets {
  prefixBytes: number;
  buckets: Record<string, string[]>;
}

function purge(file: string): void {
  const path = isAbsolute(file) ? file : join(ROOT, file);
  const domains = readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => l.split(/\s+/)[0]!.toLowerCase()); // first token; tolerates "domain\t(rang …)"
  if (domains.length === 0)
    throw new Error(`aucun domaine à purger dans ${path} (tout est commenté ?)`);

  // Full 64-hex hashes of every poisoned host-nu key.
  const remove = new Set<string>();
  for (const d of domains) for (const k of hostKeys(d)) remove.add(sha256hex(k));

  const bucketsPath = join(KANON_DIR, "buckets.json");
  const src = JSON.parse(readFileSync(bucketsPath, "utf8")) as Buckets;
  const prefixBytes = src.prefixBytes;
  const hashBytes = loadBinary().hashBytes; // keep the artifact's truncation width

  const keptFulls: string[] = [];
  const buckets: Record<string, string[]> = {};
  let removed = 0;
  for (const [prefix, fulls] of Object.entries(src.buckets)) {
    const kept = fulls.filter((h) => {
      if (remove.has(h)) { removed++; return false; }
      return true;
    });
    if (kept.length > 0) {
      buckets[prefix] = kept;
      keptFulls.push(...kept);
    }
  }
  const prefixes = Object.keys(buckets).sort();

  // Rewrite all three from the same (now-clean) source of truth.
  const bin = encodeKanonBinary(keptFulls, prefixBytes, hashBytes);
  writeFileSync(join(KANON_DIR, "kanon.bin"), bin);
  writeFileSync(join(KANON_DIR, "prefixes.json"), JSON.stringify({ prefixBytes, prefixes }));
  writeFileSync(bucketsPath, JSON.stringify({ prefixBytes, buckets }));

  console.log(`  purgé ${removed} hash(es) pour ${domains.length} domaine(s)`);
  console.log(`  artefacts réécrits : kanon.bin (${(bin.length / 1024).toFixed(0)} Ko), prefixes.json, buckets.json`);
}

function main(): void {
  const purgeIdx = process.argv.indexOf("--purge");
  if (purgeIdx !== -1) {
    const file = process.argv[purgeIdx + 1];
    if (!file) throw new Error("usage : --purge <fichier-domaines>");
    purge(file);
  } else {
    scan();
  }
}

main();
