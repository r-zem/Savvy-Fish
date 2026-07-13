#!/usr/bin/env python3
"""Build the legit URL corpus — "our own Tranco, but URLs" — from the Common
Crawl columnar index, for the URL-level CNN (the domain CNN corpus stays
untouched; this feeds train/data/url/ only).

Why real crawled URLs: synthesizing paths onto legit hostnames would teach the
model the synthesis artifact, and keeping bare hostnames on the legit side
while 75% of phishing URLs carry a path would teach "has a path => phishing" —
the same class of bug as the www./subdomain bias and the proton/P1 incident.
Common Crawl page URLs are link-reachable pages, a fair proxy for real
navigation targets.

Discipline (mirrors tools/ingest-umbrella.ts, one level up — URLs, not hosts):
  1. source = cc-index parquet (crawl=$CRAWL, subset=warc), fetch_status=200,
     http(s) only, sane length;
  2. VET: url_host_registered_domain (PSL, computed by CC) must be in the
     Tranco list — Tranco stays the legitimacy filter, never the corpus;
  3. PURGE: any registrable seen anywhere on the phishing side is excluded
     entirely (train/data/url/phishing-registrables.txt, built by
     `npm run data:url:purge`) — a domain with phishing history (dedicated or
     compromised) must not contribute "legit" URLs. Cost accepted: the most
     abused hosters (google.com, weebly.com...) contribute nothing; in prod P3
     hides popular registrables from the suspicion engines anyway.
  4. CAP: at most SHARD_CAP URLs per registrable within a shard, then CAP (10)
     per registrable globally, so no site dictates what a legit URL looks like.
     "Random" pick = ORDER BY hash(url || seed): uniform like random(), but
     DETERMINISTIC (reproducible bit-for-bit, independent of thread count).
  5. TRIM: full pool -> legit_url.full.txt ; legit_url.txt = first TARGET rows
     of the hash-shuffled pool (default 3x the http(s) phishing URL count).

Resumable: one cache file per shard under train/data/url/cc-cache/ ; a re-run
skips cached shards.

THROTTLING (learned 2026-07-09): data.commoncrawl.org rate-limits per IP after
~10 GB at full speed — throughput collapses to ~100 KB/s and DuckDB queries
appear to hang (observed: 3 h wedged on one shard). Countermeasures built in:
  - the URL is REBUILT from the light parquet columns (protocol/host/port/
    path/query) instead of reading the fat `url` column (~2x fewer bytes);
    self-checked at startup against `url` on 20k real rows (RECONSTRUCT=0
    falls back to the plain column);
  - startup speed gate: below MIN_SPEED_KBPS (default 1000) the script refuses
    to start — re-run later, the throttle window has to lift;
  - per-shard watchdog (SHARD_TIMEOUT, default 900 s) interrupts a wedged
    query; if the speed probe then says "throttled", the run STOPS cleanly
    (exit 75) instead of burning retries — just re-run the same command later;
  - a politeness pause (PAUSE, default 5 s) between shards.

Usage (venv .venv):
  python3 train/ingest_cc_urls.py                  # full run (~4-5 h unthrottled)
  MAX_SHARDS=2 python3 train/ingest_cc_urls.py     # smoke test (no finalize)
  FORCE_FINAL=1 python3 train/ingest_cc_urls.py    # finalize despite missing shards

Env: CRAWL (default CC-MAIN-2026-25), CAP=10, SHARD_CAP=20, SEED=42,
     MAX_URL_CHARS=800, TARGET (default 3x phishing), MAX_SHARDS, FORCE_FINAL,
     MIN_SPEED_KBPS (0 = no gate), SHARD_TIMEOUT, PAUSE, RECONSTRUCT.
"""
import gzip
import json
import os
import re
import sys
import threading
import time
import urllib.request

import duckdb

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "train", "data")
URL_DIR = os.path.join(DATA, "url")
CACHE_DIR = os.path.join(URL_DIR, "cc-cache")

CRAWL = os.environ.get("CRAWL", "CC-MAIN-2026-25")
CAP = int(os.environ.get("CAP", "10"))
SHARD_CAP = int(os.environ.get("SHARD_CAP", "20"))
SEED = os.environ.get("SEED", "42")
MAX_URL_CHARS = int(os.environ.get("MAX_URL_CHARS", "800"))
MAX_SHARDS = int(os.environ["MAX_SHARDS"]) if os.environ.get("MAX_SHARDS") else None
FORCE_FINAL = os.environ.get("FORCE_FINAL") == "1"
# Watchdog: a DuckDB query can wedge itself (observed: 3 h at 88% CPU on one
# shard, zero bytes written — no error, so retries never fire). Past this many
# seconds the query is interrupt()ed, which surfaces as a duckdb.Error and goes
# through the normal retry path. Normal shards run 35 s - 7 min.
SHARD_TIMEOUT = int(os.environ.get("SHARD_TIMEOUT", "900"))
MIN_SPEED_KBPS = int(os.environ.get("MIN_SPEED_KBPS", "1000"))
PAUSE = float(os.environ.get("PAUSE", "5"))
RECONSTRUCT = os.environ.get("RECONSTRUCT", "1") == "1"

# WARC-Target-URI rebuilt from the light columns; drops only the (vanishingly
# rare) userinfo@ part. Verified against the `url` column at startup.
URL_EXPR = (
    "url_protocol || '://' || url_host_name || "
    "CASE WHEN url_port IS NOT NULL THEN ':' || url_port ELSE '' END || "
    "coalesce(url_path, '') || "
    "CASE WHEN url_query IS NOT NULL AND url_query <> '' THEN '?' || url_query ELSE '' END"
)

TRANCO_FILE = os.path.join(DATA, "tranco.txt")
PURGE_FILE = os.path.join(URL_DIR, "phishing-registrables.txt")
PHISHING_URL_FILE = os.path.join(URL_DIR, "phishing_url.txt")
OUT_FULL = os.path.join(URL_DIR, "legit_url.full.txt")
OUT_TRIM = os.path.join(URL_DIR, "legit_url.txt")
OUT_META = os.path.join(URL_DIR, "legit_url.meta.json")

CC_BASE = "https://data.commoncrawl.org"


def log(msg: str) -> None:
    print(msg, flush=True)


def shard_paths() -> list[str]:
    """Parquet paths of the crawl's warc subset (cached locally)."""
    cache = os.path.join(CACHE_DIR, f"{CRAWL}.paths.txt")
    if not os.path.exists(cache):
        url = f"{CC_BASE}/crawl-data/{CRAWL}/cc-index-table.paths.gz"
        log(f"  télécharge la liste des shards : {url}")
        raw = urllib.request.urlopen(url, timeout=60).read()
        lines = gzip.decompress(raw).decode().splitlines()
        warc = [l for l in lines if "/subset=warc/" in l]
        if not warc:
            sys.exit(f"  ! aucun shard subset=warc pour {CRAWL}")
        with open(cache, "w") as f:
            f.write("\n".join(warc) + "\n")
    with open(cache) as f:
        return [l.strip() for l in f if l.strip()]


def open_con() -> duckdb.DuckDBPyConnection:
    con = duckdb.connect()
    con.execute("INSTALL httpfs; LOAD httpfs;")
    for pragma in ("SET http_retries=5", "SET http_timeout=120000",
                   "SET memory_limit='4GB'", "SET preserve_insertion_order=false"):
        try:
            con.execute(pragma)
        except duckdb.Error:
            pass  # older duckdb without the setting
    # vetted = Tranco minus every phishing-side registrable.
    con.execute(
        "CREATE TABLE vetted AS "
        "SELECT trim(column0) AS dom FROM read_csv(?, header=false, columns={'column0':'VARCHAR'}) "
        "EXCEPT "
        "SELECT trim(column0) FROM read_csv(?, header=false, columns={'column0':'VARCHAR'})",
        [TRANCO_FILE, PURGE_FILE],
    )
    return con


def scan_shard(con: duckdb.DuckDBPyConnection, path: str, out_tsv: str) -> int:
    """One shard -> cache tsv.gz (dom, url), SHARD_CAP random-by-hash per dom."""
    # tmp- prefix: keeps gzip extension detection working for the count below,
    # and stays OUT of the finalize glob (part-*.tsv.gz) if a run is killed.
    tmp = os.path.join(os.path.dirname(out_tsv), "tmp-" + os.path.basename(out_tsv))
    url_expr = URL_EXPR if RECONSTRUCT else "url"
    watchdog = threading.Timer(SHARD_TIMEOUT, con.interrupt)
    watchdog.start()
    try:
        con.execute(
            f"""
        COPY (
          SELECT dom, url FROM (
            SELECT dom, url,
                   row_number() OVER (
                     PARTITION BY dom
                     ORDER BY hash(url || '|{SEED}')) AS rn
            FROM (
              SELECT url_host_registered_domain AS dom, {url_expr} AS url
              FROM read_parquet('{CC_BASE}/{path}')
              WHERE fetch_status = 200
                AND url_protocol IN ('http', 'https')
                AND url_host_registered_domain IN (SELECT dom FROM vetted)
            )
            WHERE length(url) BETWEEN 12 AND {MAX_URL_CHARS}
              AND NOT regexp_matches(url, '[\\t\\n\\r "]')
          ) WHERE rn <= {SHARD_CAP}
        ) TO '{tmp}' (FORMAT CSV, DELIMITER '\\t', HEADER false, COMPRESSION gzip, QUOTE '')
        """
        )
        kept = con.execute(
            "SELECT count(*) FROM read_csv(?, delim='\t', header=false, quote='', "
            "columns={'dom':'VARCHAR','url':'VARCHAR'})",
            [tmp],
        ).fetchone()[0]
    finally:
        watchdog.cancel()
    os.replace(tmp, out_tsv)
    return kept


def probe_speed_kbps(path: str, nbytes: int = 2_000_000) -> float:
    """Range-download nbytes from a shard, return KB/s (0.0 on any failure)."""
    req = urllib.request.Request(f"{CC_BASE}/{path}", headers={"Range": f"bytes=0-{nbytes - 1}"})
    try:
        t0 = time.time()
        got = 0
        with urllib.request.urlopen(req, timeout=90) as r:
            while True:
                chunk = r.read(262144)
                if not chunk:
                    break
                got += len(chunk)
        return got / 1024 / max(time.time() - t0, 0.001)
    except OSError:
        return 0.0


def verify_reconstruction(con: duckdb.DuckDBPyConnection, path: str) -> None:
    """Rebuilt URL must equal the `url` column on real rows (train/serve rigor:
    the corpus must contain what the crawl actually saw, not an approximation)."""
    total, bad = con.execute(
        f"""WITH s AS (SELECT * FROM read_parquet('{CC_BASE}/{path}') LIMIT 20000)
            SELECT count(*), sum(CASE WHEN url = {URL_EXPR} THEN 0 ELSE 1 END) FROM s"""
    ).fetchone()
    log(f"  reconstruction URL : {bad}/{total} écarts vs colonne url")
    if bad and bad / total > 0.002:
        sys.exit("  ! reconstruction trop divergente — relancer avec RECONSTRUCT=0")


def phishing_httpx_count() -> int:
    n = 0
    with open(PHISHING_URL_FILE, encoding="utf-8", errors="replace") as f:
        for line in f:
            if re.match(r"^https?://", line):
                n += 1
    return n


def finalize(con: duckdb.DuckDBPyConnection, shards_scanned: int) -> None:
    target = int(os.environ["TARGET"]) if os.environ.get("TARGET") else 3 * phishing_httpx_count()
    glob = os.path.join(CACHE_DIR, "part-*.tsv.gz")
    log(f"  finalize : cap global {CAP}/eTLD+1, cible {target} URLs")

    con.execute(
        f"""
        CREATE TABLE pool AS
        SELECT dom, url FROM (
          SELECT dom, url, row_number() OVER (
                   PARTITION BY dom ORDER BY hash(url || '|{SEED}|global')) AS rn
          FROM (SELECT DISTINCT dom, url
                FROM read_csv('{glob}', delim='\t', header=false, quote='',
                              columns={{'dom':'VARCHAR','url':'VARCHAR'}}))
        ) WHERE rn <= {CAP}
        """
    )
    pool, doms = con.execute("SELECT count(*), count(DISTINCT dom) FROM pool").fetchone()
    if pool < target:
        log(f"  ! pool ({pool}) < cible ({target}) : legit_url.txt = tout le pool")

    order = f"ORDER BY hash(url || '|{SEED}|shuffle')"
    con.execute(
        f"COPY (SELECT url FROM pool {order}) TO '{OUT_FULL}' (FORMAT CSV, HEADER false, QUOTE '')"
    )
    con.execute(
        f"COPY (SELECT url FROM pool {order} LIMIT {target}) TO '{OUT_TRIM}' (FORMAT CSV, HEADER false, QUOTE '')"
    )

    # Structural stats, side by side with the phishing corpus: if the classes
    # differ wildly on path/query presence or length, the model may learn the
    # collection artifact instead of the lexical signal (www.-bias, generalized).
    def stats(rel: str) -> dict:
        row = con.execute(
            f"""SELECT count(*),
                       avg(CASE WHEN regexp_matches(url, '^https?://[^/]+/.') THEN 1 ELSE 0 END),
                       avg(CASE WHEN contains(url, '?') THEN 1 ELSE 0 END),
                       approx_quantile(length(url), 0.5), approx_quantile(length(url), 0.9),
                       approx_quantile(length(url), 0.95)
                FROM {rel}"""
        ).fetchone()
        return {"count": row[0], "with_path": round(row[1], 4), "with_query": round(row[2], 4),
                "len_p50": row[3], "len_p90": row[4], "len_p95": row[5]}

    # \x01 delimiter = read each line as a single column (URLs contain , and \t-free).
    con.execute(
        "CREATE TABLE phish AS SELECT column0 AS url FROM read_csv(?, header=false, delim='\x01', "
        "quote='', columns={'column0':'VARCHAR'}) WHERE url SIMILAR TO 'https?://.*'",
        [PHISHING_URL_FILE],
    )
    trim_stats = stats(f"(SELECT url FROM pool {order} LIMIT {target})")
    meta = {
        "crawl": CRAWL,
        "generated": time.strftime("%Y-%m-%d %H:%M:%S"),
        "seed": SEED, "cap_global": CAP, "cap_shard": SHARD_CAP,
        "max_url_chars": MAX_URL_CHARS, "shards_scanned": shards_scanned,
        "vetted_domains": con.execute("SELECT count(*) FROM vetted").fetchone()[0],
        "pool_urls": pool, "pool_domains": doms, "target": target,
        "legit_url_txt": trim_stats,
        "legit_url_full_txt": stats("pool"),
        "phishing_httpx": stats("phish"),
    }
    with open(OUT_META, "w") as f:
        json.dump(meta, f, indent=2)
    log(f"  -> {OUT_TRIM} : {trim_stats['count']} URLs ({doms} eTLD+1 dans le pool)")
    log(f"  -> {OUT_FULL} : {pool} URLs (pool complet)")
    log(f"  -> {OUT_META}")
    log(f"  légit  : path {trim_stats['with_path']:.1%}, query {trim_stats['with_query']:.1%}, "
        f"p50 {trim_stats['len_p50']}, p90 {trim_stats['len_p90']}")
    p = meta["phishing_httpx"]
    log(f"  phish  : path {p['with_path']:.1%}, query {p['with_query']:.1%}, "
        f"p50 {p['len_p50']}, p90 {p['len_p90']}")


def main() -> None:
    for path, hint in [(TRANCO_FILE, ""), (PHISHING_URL_FILE, ""),
                       (PURGE_FILE, " — lancer `npm run data:url:purge`")]:
        if not os.path.exists(path):
            sys.exit(f"  ! fichier requis manquant : {path}{hint}")
    os.makedirs(CACHE_DIR, exist_ok=True)

    shards = shard_paths()
    if MAX_SHARDS is not None:
        shards = shards[:MAX_SHARDS]
    con = open_con()
    log(f"  {CRAWL} : {len(shards)} shards, vetted = "
        f"{con.execute('SELECT count(*) FROM vetted').fetchone()[0]} domaines "
        f"(Tranco − purge phishing)")

    def cache_path(path: str) -> str:
        name = os.path.basename(path).split("-b")[0]  # part-00150
        return os.path.join(CACHE_DIR, f"{name}.tsv.gz")

    pending = [p for p in shards if not os.path.exists(cache_path(p))]
    if pending:
        if MIN_SPEED_KBPS > 0:
            kbps = probe_speed_kbps(pending[0])
            log(f"  débit mesuré : {kbps:.0f} Ko/s")
            if kbps < MIN_SPEED_KBPS:
                sys.exit(f"  ! < {MIN_SPEED_KBPS} Ko/s : Common Crawl bride cette IP — "
                         f"relancer la même commande plus tard (reprise automatique)")
        if RECONSTRUCT:
            verify_reconstruction(con, pending[0])

    done = 0
    for i, path in enumerate(shards):
        name = os.path.basename(path).split("-b")[0]
        out_tsv = cache_path(path)
        if os.path.exists(out_tsv):
            done += 1
            continue
        for attempt in range(1, 4):
            try:
                t0 = time.time()
                kept = scan_shard(con, path, out_tsv)
                log(f"  {name}: kept={kept} ({time.time() - t0:.0f}s) [{i + 1}/{len(shards)}]")
                done += 1
                time.sleep(PAUSE)
                break
            except (duckdb.Error, OSError) as e:
                log(f"  ! {name} tentative {attempt}/3 : {type(e).__name__}: {e}")
                try:
                    con.close()
                except Exception:
                    pass
                if isinstance(e, duckdb.InterruptException) and MIN_SPEED_KBPS > 0:
                    kbps = probe_speed_kbps(path)
                    if kbps < MIN_SPEED_KBPS:
                        log(f"  ! débit {kbps:.0f} Ko/s : bridage CC détecté — arrêt propre, "
                            f"relancer la même commande plus tard ({done}/{len(shards)} en cache)")
                        sys.exit(75)
                time.sleep(15 * attempt)
                con = open_con()
        else:
            log(f"  ! {name} ABANDONNÉ après 3 tentatives")

    if done == len(shards) and MAX_SHARDS is None:
        finalize(con, done)
    elif FORCE_FINAL:
        log(f"  FORCE_FINAL=1 : finalize sur {done}/{len(shards)} shards")
        finalize(con, done)
    else:
        log(f"  {done}/{len(shards)} shards en cache — pas de finalize "
            f"(relancer sans MAX_SHARDS, ou FORCE_FINAL=1)")


main()
