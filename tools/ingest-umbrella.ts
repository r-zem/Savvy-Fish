// Build the legit corpus from the Cisco Umbrella top-1M list (full DNS query
// names, WITH subdomains) instead of Tranco (bare registrable domains only).
// Rationale: with Tranco, 0.00% of legit training examples carried a subdomain
// vs 68% of phishing, so the model learned "any subdomain => phishing"
// (prefixing "www." pushed the legit FPR to ~100% — see remarques.md, rem. 3).
//
// Umbrella ranks DNS *popularity*, not legitimacy: it is full of reverse-DNS
// junk (*.arpa), device/telemetry hostnames, and even malware domains (botnets
// generate lots of DNS). So this script does NOT take it as-is:
//
//   1. keep only well-formed public hostnames (no IPs, no *.arpa/.local…);
//   2. VET each hostname: its eTLD+1 must be in the Tranco list — Tranco is no
//      longer the corpus source, but it remains the legitimacy filter;
//   3. drop any exact hostname present in the phishing corpus (label conflict:
//      the human-verified phishing label wins over DNS popularity);
//   4. cap hostnames per eTLD+1 (rank order) so *.google.com / *.amazonaws.com
//      don't flood the corpus.
//
// Output: one hostname per line, Umbrella rank order — the drop-in LEGIT_FILE
// for the normal pipeline. Then re-run the split + training from scratch
// (`bash train/run-split-eval.sh`): the split MUST be redone on the merged
// corpus (grouping by eTLD+1 only prevents train/test leakage if re-applied).
//
// Option UNION_TRANCO=<fraction 0..1> : re-injecte une fraction des registrables
// Tranco ABSENTS d'Umbrella (échantillonnés à pas régulier pour garder l'étalement
// de rang), sous leur forme `www.X` UNIQUEMENT — jamais nus. Rationale : Umbrella
// seul ne couvre que ~17% des eTLD+1 de Tranco (perte de diversité), mais ajouter
// des registrables nus en masse re-biaiserait le légitime vers "sans sous-domaine"
// (l'artefact d'origine). La forme www. restaure la diversité SANS re-creuser cet
// écart, et www.X est légitime par construction quand X l'est. Garde-fou après
// réentraînement : l'A/B www. (delta ≈ 0, zéro franchissement au seuil déployé).
//
//   npx tsx tools/ingest-umbrella.ts
//   MAX_PER_ETLD1=10 npx tsx tools/ingest-umbrella.ts
//   UNION_TRANCO=0.4 npx tsx tools/ingest-umbrella.ts   # +40% des Tranco absents, en www.
//   UMBRELLA_FILE=... VETTING_FILE=... OUT_FILE=... npx tsx tools/ingest-umbrella.ts

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { parse } from "tldts";

const DATA = join(dirname(fileURLToPath(import.meta.url)), "..", "train", "data");
const UMBRELLA_FILE = process.env.UMBRELLA_FILE ?? join(DATA, "cisco-top-1m.csv");
const VETTING_FILE = process.env.VETTING_FILE ?? join(DATA, "tranco.txt");
const PHISHING_FILE = process.env.PHISHING_FILE ?? join(DATA, "phishing.txt");
const OUT_FILE = process.env.OUT_FILE ?? join(DATA, "legit.txt");
const MAX_PER_ETLD1 = process.env.MAX_PER_ETLD1 ? parseInt(process.env.MAX_PER_ETLD1, 10) : 5;
const UNION_TRANCO = process.env.UNION_TRANCO ? parseFloat(process.env.UNION_TRANCO) : 0;

// Valid public hostname: letters/digits/hyphens labels, at least one dot.
// Underscores (_dmarc…) and IP literals are DNS-queryable but not browsable.
const HOSTNAME_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const JUNK_SUFFIXES = [".arpa", ".local", ".internal", ".home", ".lan", ".test", ".invalid", ".localhost"];

function readLines(path: string): string[] {
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

/** Exact hostname of a phishing entry (bare host or full URL). */
function phishingHost(line: string): string {
  let s = line.toLowerCase();
  if (/^[a-z]+:\/\//.test(s)) {
    try {
      return new URL(s).hostname.replace(/\.$/, "");
    } catch {
      s = s.replace(/^[a-z]+:\/\//, "");
    }
  }
  return s.split("/")[0]!.split("?")[0]!.replace(/\.$/, "");
}

function main(): void {
  if (resolve(OUT_FILE) === resolve(VETTING_FILE)) {
    console.error("  ! OUT_FILE == VETTING_FILE: le vetting serait pollué par sa propre sortie");
    process.exit(1);
  }
  for (const [label, path] of [["umbrella", UMBRELLA_FILE], ["vetting", VETTING_FILE], ["phishing", PHISHING_FILE]] as const) {
    if (!existsSync(path)) {
      console.error(`  ! fichier ${label} introuvable : ${path}`);
      process.exit(1);
    }
  }

  if (UNION_TRANCO < 0 || UNION_TRANCO > 1 || Number.isNaN(UNION_TRANCO)) {
    console.error("  ! UNION_TRANCO doit être une fraction dans [0, 1]");
    process.exit(1);
  }

  // Vetting set: registrable domains from the Tranco list (bare lines).
  // Kept as an array too: UNION_TRANCO samples it in rank order.
  const trancoList = readLines(VETTING_FILE).map((l) => l.toLowerCase());
  const vetted = new Set(trancoList);
  // Exact-host exclusions from the phishing corpus.
  const phishHosts = new Set(readLines(PHISHING_FILE).map(phishingHost));

  const perEtld1 = new Map<string, number>();
  const seen = new Set<string>();
  const kept: string[] = [];
  let malformed = 0, junkTld = 0, notVetted = 0, phishCollision = 0, capped = 0, dupes = 0;
  let withSub = 0, wwwOnly = 0;

  // Umbrella CSV: "rank,hostname" (rank order = file order; keep it).
  for (const line of readLines(UMBRELLA_FILE)) {
    const comma = line.indexOf(",");
    const host = (comma >= 0 ? line.slice(comma + 1) : line).trim().toLowerCase().replace(/\.$/, "");

    if (!HOSTNAME_RE.test(host) || IPV4_RE.test(host)) { malformed++; continue; }
    if (JUNK_SUFFIXES.some((s) => host.endsWith(s))) { junkTld++; continue; }
    if (seen.has(host)) { dupes++; continue; }
    seen.add(host);

    const parsed = parse(host);
    const registrable = parsed.domain;
    if (!registrable || parsed.isIp) { malformed++; continue; }
    if (!vetted.has(registrable)) { notVetted++; continue; }
    if (phishHosts.has(host)) { phishCollision++; continue; }

    const n = perEtld1.get(registrable) ?? 0;
    if (n >= MAX_PER_ETLD1) { capped++; continue; }
    perEtld1.set(registrable, n + 1);

    kept.push(host);
    const sub = parsed.subdomain ?? "";
    if (sub) withSub++;
    if (sub === "www") wwwOnly++;
  }

  // UNION_TRANCO: add a rank-spread fraction of the Tranco registrables that
  // Umbrella didn't cover, ONLY as their `www.` form (never bare — see header).
  let unionAdded = 0, unionSkipped = 0;
  if (UNION_TRANCO > 0) {
    const absent = trancoList.filter((d) => !perEtld1.has(d));
    const step = 1 / UNION_TRANCO;
    for (let i = 0; i < absent.length; i += step) {
      const host = "www." + absent[Math.floor(i)]!;
      if (!HOSTNAME_RE.test(host) || phishHosts.has(host) || seen.has(host)) {
        unionSkipped++;
        continue;
      }
      seen.add(host);
      kept.push(host);
      perEtld1.set(absent[Math.floor(i)]!, 1);
      unionAdded++;
      withSub++;
      wwwOnly++;
    }
  }

  writeFileSync(OUT_FILE, kept.join("\n") + "\n");

  const pct = (a: number) => ((100 * a) / Math.max(1, kept.length)).toFixed(1) + " %";
  console.log(`  umbrella: ${UMBRELLA_FILE}`);
  console.log(`  rejetés : ${malformed} malformés/IP, ${junkTld} junk (.arpa…), ${dupes} doublons,`);
  console.log(`            ${notVetted} hors vetting Tranco, ${phishCollision} collisions phishing, ${capped} au-delà du cap (${MAX_PER_ETLD1}/eTLD+1)`);
  if (UNION_TRANCO > 0) {
    console.log(`  union   : +${unionAdded} registrables Tranco absents d'Umbrella, en forme www. (fraction ${UNION_TRANCO}, ${unionSkipped} écartés)`);
  }
  console.log(`  gardés  : ${kept.length} hostnames (${perEtld1.size} eTLD+1)`);
  console.log(`            avec sous-domaine: ${withSub} (${pct(withSub)}), dont "www" seul: ${wwwOnly} (${pct(wwwOnly)})`);
  console.log(`  écrit   : ${OUT_FILE}`);
  console.log(`  suite   : bash train/run-split-eval.sh  (split à REFAIRE, jamais d'ajout aux splits existants)`);
}

main();
