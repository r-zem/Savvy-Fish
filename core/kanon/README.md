# PhishGuard — Blocklist k-anonymity (« kanon »)

La blocklist est le moteur de **certitude** de PhishGuard : elle ne devine pas,
elle confirme qu'une URL figure dans un flux de phishing/malware connu. « kanon »
= *k-anonymity*, la technique qui rend ce test **exact (0 faux positif)** et
**privacy-first** (rien de la navigation ne quitte l'appareil).

> C'est la référence unique du sous-système blocklist : format, code, sources,
> build/rafraîchissement, vetting, cure, et l'articulation avec l'allowlist. À lire
> avant de toucher `core/kanon/`, `tools/build-kanon.ts`, `tools/alive-check.ts`
> ou `dist/kanon/`.

---

## 1. Pourquoi k-anonymity

Un match blocklist bloque **durement** (interstitiel rouge). Un faux positif y est
donc coûteux. Deux propriétés non négociables :

- **0 faux positif** : un filtre probabiliste (Bloom, ~0,1–0,2 % FP) bannirait 1
  site légitime sur ~500 — inacceptable. kanon confirme le hash **exact**.
- **0 fuite réseau en navigation normale** : le client ne teste que des **préfixes
  de hash locaux**. En prod v1 la confirmation est **elle aussi locale** (l'artefact
  compact `kanon.bin` est embarqué), donc `mayLeakData = false` — rien ne sort.

Le nom « k-anonymity » vient de l'option *backend* (cf. §9) : si un jour le flux
dépasse la taille embarquable, le client peut envoyer un simple **préfixe** partagé
par un grand ensemble d'URLs (le serveur ne sait pas laquelle vous avez). En v1 on
n'en a pas besoin : tout est local.

---

## 2. Modèle de confiance (hiérarchie)

La blocklist ne vit pas seule. L'ordre de priorité (du plus fort au plus faible) :

| Niveau | Mécanisme | Effet sur la blocklist |
|---|---|---|
| **`isKnownLegitDomain`** (`core/brands.ts`) | notre liste curatée `brands.legit`, en dur dans le code | **prime sur tout** — JAMAIS bloqué (§8), NON NÉGOCIABLE |
| **Blocklist / kanon** | `dist/kanon/kanon.bin` (feed) | **bloque** les URLs confirmées |
| **Override utilisateur** | `hasBlocklistOverride` (confirmation renforcée) | **silence durablement** un match blocklist (§10) |
| **Allowlist ordinaire** | `has` (un clic) | ne silence **que** la suspicion, **pas** la blocklist |

Autrement dit : `brands.legit` neutralise la blocklist d'office ; hors de cette
liste, un match s'affiche mais l'utilisateur peut le taire via l'override renforcé.
La blocklist a `bypassableByAllowlist = false` (moteur de certitude).

---

## 3. Les artefacts (`dist/kanon/`)

`tools/build-kanon.ts` produit **trois** fichiers, à destinations différentes :

| Fichier | Rôle | Destination |
|---|---|---|
| **`kanon.bin`** | hashes tronqués 8 o, triés — filtre **et** confirmation en place | **EMBARQUÉ dans l'extension** (défaut prod) |
| `buckets.json` | `préfixe → hashes complets` | **backend** (`tools/kanon-server.ts`), option future |
| `prefixes.json` | liste des préfixes | DB du câblage HTTP (`HttpConfirmer`), option future |

En prod l'extension n'embarque **que `kanon.bin`** (`data/kanon/kanon.bin`, cf.
`build-ext.ts` qui le **copie** — il ne le régénère pas).

### Format binaire `kanon.bin` (`binary.ts`)

En-tête 12 o puis payload :

```
0..3   magic "PGKN"
4      version (1)
5      prefixBytes   (largeur du filtre de préfixes, défaut 4)
6      hashBytes     (largeur des hashes tronqués, >= 8)
7      réservé (0)
8..11  count (uint32 little-endian)
12..   count hashes de hashBytes octets, TRIÉS, dédupliqués
```

Le tableau trié sert les deux étapes **en place** par recherche binaire (pas de
`Set` matérialisé, pas de `JSON.parse` de 12 Mo dans le service worker). Troncature
8 o ⇒ proba de collision accidentelle ~2⁻⁶⁴ par clé légitime, pour ~1/12ᵉ du poids
du JSON. Plancher `MIN_HASH_BYTES = 8` (= `MIN_CONFIRM_HEX` = 16 hex).

---

## 4. Le code (`core/kanon/`)

| Fichier | Contenu |
|---|---|
| `hash.ts` | `sha256hex` (Web Crypto, identique client/builder), `prefixOf` |
| `blocklist-kanon.ts` | `KAnonymityBlocklist.test(url)` — le test en 2 étapes ; interface `PrefixSet` ; plancher `MIN_CONFIRM_HEX` |
| `confirmer.ts` | `Confirmer` : `LocalConfirmer` (offline), `HttpConfirmer` (backend), + `KanonBinaryConfirmer` (dans binary.ts) |
| `binary.ts` | codec `kanon.bin` : `encodeKanonBinary`, `KanonBinary` (parse + `has`/`hashesForPrefix`), `KanonBinaryConfirmer` |
| `artifacts.ts` | `binaryKanonDeps(bytes)` / `localKanonDeps` / `kanonDeps` → `EngineDeps.kanon` |

Le **moteur** qui émet le signal est `core/engines/blocklist-kanon.ts`
(`KAnonBlocklistEngine`, `name = "blocklist"`). La variante Bloom
(`core/engines/blocklist.ts`) reste pour le **banc/dev** uniquement.

---

## 5. Comment un test se déroule

Pour une URL visitée, `lookupKeys` (`core/canonicalize.ts`) produit **3 clés** —
`host+path+query`, `host+path`, `host` nu — testées contre l'artefact :

1. **Filtre de préfixes (local, sans réseau)** : hash SHA-256 de chaque clé,
   préfixe (4 o) cherché dans `kanon.bin`. Aucun match ⇒ fin, rien ne sort.
2. **Confirmation exacte (sur match de préfixe, rare)** : on récupère les hashes du
   bucket et on confirme par **égalité** (hash complet) ou **`startsWith` ≥ 8 o**
   (troncature). Une collision de préfixe est ainsi rejetée ⇒ **0 FP**.

Une entrée de feed **host-level** (ligne sans chemin) insère la clé `host` nu ⇒
bloque **tout** le site. Une entrée **path-level** insère `full`+`hostPath` ⇒ bloque
**cette page seulement** (site légitime piraté : on ne bannit pas tout le domaine).
C'est `insertKeys` vs `lookupKeys` dans `canonicalize.ts`.

---

## 6. Câblage moteur

```ts
// platform/shared/load-deps.ts — l'extension charge kanon.bin puis :
kanon: binaryKanonDeps(kanonBin)          // -> EngineDeps.kanon

// core/engines/index.ts — buildEngines :
if (deps.kanon) engines.push(new KAnonBlocklistEngine(
  new KAnonymityBlocklist(deps.kanon.prefixes, deps.kanon.confirmer, deps.kanon.prefixBytes),
  deps.kanon.confirmer.mayLeakData));      // kanon prioritaire sur le Bloom
```

Le moteur court-circuite en tête d'`analyze()` si
`isKnownLegitDomain(registrableDomain)` (§8). L'orchestrateur retire le moteur
(non-bypassable) uniquement pour un domaine **overridé** (§10).

---

## 7. La source de la blocklist

**La blocklist = union des flux, moins les domaines morts :**

- `train/data/phishing.txt` (~391 k, source Phishing.Database, hostnames nus) ;
- **toute liste `train/data/feeds-extra/*.txt`** (ajouts manuels : un hôte ou une
  URL par ligne, `#` = commentaire) — incluse d'office par l'alive-check (§8bis).

`phishing.txt` et `feeds-extra/` sont versionnés (build reproductible depuis le
dépôt) ; le reste de `train/data/` (corpus d'entraînement dérivés) ne l'est pas.
Les listes extra n'alimentent QUE la blocklist — ni l'entraînement, ni la purge P3
(qui lit `phishing.txt`). Un domaine mort dans le flux est inoffensif (il ne se
visite pas) mais alourdit l'artefact — d'où l'alive-filter (§8bis) qui ne garde
que les vivants.

> **`compromised_url.csv` RETIRÉ (2026-07-09)** : ce feed « Current compromised URLs »
> (~281 k) était de **qualité médiocre** — il citait explicitement des sites légitimes
> (Dropbox, Google Drive…) → risque de FP blocklist (le vetting `brands.legit` n'en
> couvre qu'une partie). Source réduite à `phishing.txt` + `feeds-extra/`.
>
> **Piège historique** : l'artefact déployé a un jour été (re)buildé depuis le
> `.csv` SEUL, sans `phishing.txt` → des domaines phishing.txt vivants n'étaient
> plus bloqués (`aucollections.com`). Toujours builder depuis **l'union** des feeds restants.

#### Comment ajouter tes listes à kanon (désormais) :

```bash
# Déposer ta liste (un hôte ou une URL par ligne, `#` = commentaire) :
cp malist.txt train/data/feeds-extra/

# Alive-check incrémental : SEULS les hôtes jamais vus sont résolus
CONCURRENCY=500 npm run kanon:alive

# Rebuild + embarquer (inchangé) :
FEED_FILE=train/data/blocklist-feed.alive.txt npm run build:kanon
```


#### Comment tout recharger :

```bash
FULL=1 CONCURRENCY=500 npm run kanon:alive
```

---

## 8bis. Construire / rafraîchir la blocklist

Trois étapes. **Ne jamais lancer `build:kanon` sans `FEED_FILE`** (le défaut = feeds
d'exemple de 11 lignes → écraserait l'artefact réel).

```bash
# 0. (Optionnel) Ajouter des domaines : déposer une liste dans
#    train/data/feeds-extra/<nom>.txt (un hôte ou une URL par ligne, `#` =
#    commentaire) — elle rejoint l'union automatiquement.

# 1. Alive-check via Cloudflare DoH (résolution DNS ; ne contacte JAMAIS les
#    sites de phishing → l'IP de l'opérateur ne touche pas l'attaquant).
#    INCRÉMENTAL par défaut : les verdicts persistent dans
#    train/data/alive-cache.tsv, seuls les hôtes JAMAIS VUS sont résolus
#    (ajouter une liste ne coûte que ses nouveaux hôtes).
CONCURRENCY=500 npm run kanon:alive
#   critère : alive = Status 0 + A/AAAA ; dead = NXDOMAIN -> DROP ;
#             uncertain (NODATA/SERVFAIL/timeout) -> GARDÉ (prudent).
#   Env : FEEDS= (remplace les défauts), OUT=, CACHE=, LIMIT=, TIMEOUT_MS=.

#    Re-check COMPLET, sur commande (~1000 hôtes/s ; 669 k hôtes ≈ 12 min ;
#    c'est aussi le SEUL chemin par lequel un domaine `dead` peut ressusciter) :
FULL=1 CONCURRENCY=500 npm run kanon:alive

#    Migration one-shot (cache vide, éviter de re-payer un run complet) :
#    importer le OUT d'un run complet ANTÉRIEUR — valable SEULEMENT si ce
#    fichier provient des feeds actuels (sinon les entrées nouvelles depuis
#    ce run seraient enregistrées `dead`).
SEED_FROM=train/data/blocklist-feed.alive.txt npm run kanon:alive

# 2. Rebuild les 3 artefacts depuis le feed alive (le vetting brands.legit §8 s'applique).
FEED_FILE=train/data/blocklist-feed.alive.txt npm run build:kanon
#   Env : PREFIX_BYTES=4, HASH_BYTES=8 (défauts).

# 3. Embarquer dans l'extension (COPIE kanon.bin, ne le régénère pas) :
npm run build:ext:firefox   # (ou :chrome), puis recharger dist/<browser>
```

Ordre de grandeur actuel (source réduite à phishing.txt + feeds-extra, 2026-07-09) :
union ~392 k → alive ~232 k → **`kanon.bin` ~1,8 Mo** (avant retrait du CSV : 669 k → 372 k → 2,9 Mo).
Le cache (`tools/alive-cache.ts`, format TSV `host  verdict  checkedAt`) est la
mémoire de l'outil : le supprimer = tout re-résoudre au prochain run.

---

## 8. Vetting `isKnownLegitDomain` > blocklist (NON NÉGOCIABLE)

Un domaine dont le registrable ∈ `brands.legit` ne peut **JAMAIS** être bloqué.
Appliqué à deux endroits (ceinture + bretelles) :

- **Au build** (`tools/feed-vetting.ts`, partagé build-kanon **et** build-blocklist) :
  toute entrée de feed dont le registrable ∈ `brands.legit` est **rejetée + loguée**.
  Ex. mesuré : 13 rejets (www.google.com, www.dropbox.com, docs/drive/sites.google.com,
  blog.naver.com, l.instagram.com…).
- **Au runtime** (`blocklist.ts` + `blocklist-kanon.ts`) : court-circuit en tête
  d'`analyze()` — protège aussi les artefacts **déjà** construits.

Le vetting se fait sur **notre liste curatée**, jamais sur Tranco (gamable, contient
du phishing). Compléter `brands.legit` sert donc DEUX usages : typosquats ET ce vetting.

---

## 9. Audit & cure de l'artefact (`tools/kanon-audit.ts`)

Pour traquer des sites **légitimes** bannis par un feed empoisonné :

```bash
npm run kanon:audit                 # SCAN : produit dist/kanon/audit-review.txt
                                    #        (tout commenté = safe par défaut)
# décommenter les légitimes confirmés, PUIS :
npx tsx tools/kanon-audit.ts --purge dist/kanon/audit-review.txt
```

Le scan croise Tranco (complet) avec l'artefact et sépare : **couverts par
`brands.legit`** (déjà neutralisés) vs **hors liste** (candidats). ⚠️ La liste est
**mixte** (Tranco contient du phishing) → **validation humaine obligatoire, pas
d'auto-purge**. `--purge` réécrit les 3 artefacts depuis `buckets.json` (source de
vérité) moins les clés purgées (bin ≡ json préservé).

---

## 10. Silencer un faux positif (override renforcé)

« Fin de l'in-silençable » (décision 2026-07-05). Un FP blocklist était bloquant à
vie ; désormais l'utilisateur peut le taire **durablement** derrière une friction
renforcée (interstitiel : **deux cases à cocher** → « Forcer la confiance »
→ message `phishguard:allowlist-override-add`). Cela pose `hasBlocklistOverride`
sur ce domaine ; l'orchestrateur retire alors le moteur de certitude. L'allowlist
**ordinaire** (un clic) ne suffit pas — un match reste visible tant qu'il n'est pas
overridé. Détail : `platform/shared/user-allowlist.ts`, `core/orchestrate.ts`,
`ui/warning.{html,js}`, et l'invariant « Allowlist = deux niveaux » dans `CLAUDE.md`.

---

## 11. Invariants & pièges

- **`build:kanon` sans `FEED_FILE` = destructeur** (écrase avec les feeds d'exemple).
- **Toujours builder depuis l'union** phishing.txt + feeds-extra/, pas un seul feed isolé.
- **Sauvegarder `dist/kanon/` avant un rebuild** tant que la nouvelle n'est pas
  validée en navigateur (l'artefact est gitignoré, non versionné).
- **Pas de `push(...spread)`** sur un feed réel dans les builders (déborde la pile) —
  boucle `for..of`.
- **kanon.bin ≡ buckets.json** doit rester vrai (le rebuild/purge les régénère
  ensemble depuis la même source).
- L'**éval** reste en Bloom par défaut (comparabilité) ; `KANON=1` bascule le banc
  sur kanon. L'allowlist n'est jamais injectée en éval.

Contrat projet (décisions, invariants, tâches restantes — pipeline de fraîcheur,
update côté extension) : `CLAUDE.md`.
