# Revue d'expert — PhishGuard (2026-07-01)

Tour complet du projet : cœur (`core/`), moteurs, ML, plateforme, UI, outillage,
corpus et artefacts d'entraînement.

## Impression générale

Projet d'une rigueur inhabituelle, y compris par rapport à des standards
industriels. Trois points marquants :

- **Discipline anti train/serve skew** : features calculées uniquement en TS,
  encodage CNN défini une fois et prouvé par test, cross-checks
  PyTorch ≡ ONNX ≡ pur-TS.
- **Éval honnête** : split groupé par domaine enregistrable, blocklist
  construite sur le train seul — la plupart des papiers académiques sur ce
  sujet ne font pas ça.
- **La promesse privacy est encodée dans le code**, pas dans la doc :
  `mayLeakData` déclaratif, porte de suspicion dans l'orchestrateur, marqueur
  `cert.lookup` qui compte la fuite même quand le cert est propre.

Le bypass asymétrique de l'allowlist (« l'utilisateur peut taire une devinette,
jamais un fait avéré ») est une distinction conceptuelle élégante ; forcer
chaque moteur à déclarer `bypassableByAllowlist` est du bon design de contrat.

Quatre remarques majeures, dont deux techniques que le banc d'éval **ne peut
structurellement pas voir**.

## Remarques majeures

### 1. Pas de dépôt git ⚠️ priorité 1

Un projet de cette qualité sans historique ni possibilité de revert : un `rm`
malheureux ou une expérimentation ratée et tout est perdu.

- `git init` + `.gitignore` (`node_modules/`, `.venv/`, `venv/`,
  `train/data/` — 247 Mo, `train/__pycache__/`, `dist/`) : dix minutes.
- Les artefacts de modèle (`train/artifacts/`, ~200 Ko pour les ONNX) méritent
  d'être versionnés, eux.
- À terme, un dépôt distant + CI qui exécute `npm run check` — aujourd'hui
  cette porte de qualité ne repose que sur la discipline personnelle.

### 2. L'extension n'existe pas encore en tant qu'extension

`platform/chrome/` et `platform/firefox/` contiennent d'excellents README qui
décrivent le câblage… au présent, mais il n'y a ni `manifest.json`, ni service
worker, ni enregistrement du content script. Tout est validé au banc, rien ne
tourne dans un navigateur.

La stratégie « moteur d'abord » était la bonne, mais c'est désormais **le
chemin critique** : la tâche « usage réel ~1 semaine pour calibrer les seuils »
et la Phase 6 sont toutes deux bloquées dessus. La coquille MV3 est la
prochaine étape, avant tout raffinement du moteur.

### 3. Biais de corpus sur `subdomain_depth` — MESURÉ, BLOQUANT

**Mesuré le 2026-07-01** (script : scorer les légitimes du test nus vs
préfixés `www.` ; seul `subdomain_depth` change côté features — `num_tokens`,
`has_affix`, `bigram_loglik` ne regardent que le label) :

- **Corpus train** (vu par la PSL, comme la feature) : légitimes avec
  sous-domaine = **0,00 %** (Tranco ne liste que des registrables) ; phishing =
  **68,17 %** (dont 53,6 % à profondeur 1). Le modèle a appris « un
  sous-domaine, n'importe lequel ⇒ phishing » quasi parfaitement.
- **LightGBM** (seuil 0.708, n=20 000 légitimes test) : delta de proba médian
  **+0,84** ; FPR au seuil **1,15 % → 99,99 %** avec un simple `www.` ;
  **98,84 %** des légitimes franchissent le seuil à cause du seul `www.`.
  Exemples : `www.shopify.com` 0,103→0,999 ; `www.deere.com` 0,064→0,999.
- **CNN** (seuil 0.819, n=2 000) : identique — FPR **0,80 % → 100,00 %**.
  Exemples : `www.repubblica.it` 0,055→1,000 ; `www.sakura.ne.jp` 0,016→0,999.
- À p≈1,0 la severity ML (0,9 × 0,85 = 0,765) dépasse le seuil block (0,75) :
  en usage réel, **quasi tout site visité via `www.` hors liste known-legit
  serait bloqué par interstitiel**. L'extension serait inutilisable dès la
  première heure — et le banc d'éval ne peut pas le voir (même distribution
  train/test).

Conséquences :

- L'importance 10× de `subdomain_depth` est un artefact, pas un signal.
- Les métriques publiées (AUC 0.964, rappel 0.814…) sont **gonflées** par ce
  signal gratuit ; sur une distribution réaliste elles baisseront (et ce sera
  honnête).

Correctif (les deux, puis réentraîner + recalculer le seuil via `evaluate.py`
+ re-passer `eval:system` avant/après, conformément aux invariants) :

1. **Corriger la distribution légitime** : compléter Tranco (registrables nus,
   par construction) avec des hostnames réels porteurs de sous-domaines —
   liste Cisco Umbrella top-1M (noms de requêtes DNS complets : `www.x.com`,
   `mail.x.com`…) et/ou augmentation `www.` sur une fraction des légitimes.
2. **Neutraliser `www`** dans `normalize.ts` (traité comme sous-domaine vide) —
   règle sûre mais partielle : ne couvre pas `docs.`, `mail.`, `shop.`…

À corriger **avant** la semaine de calibration au ressenti et avant la
coquille MV3 (sinon le premier essai réel sera un mur d'interstitiels).

**Correctif 2 : appliqué puis ANNULÉ le 2026-07-01 (décision : correction
par les données uniquement).** Le strip du label `www` dans `normalize.ts` a
été testé puis retiré — enseignements de l'essai :

- Il corrigeait LightGBM à 100 % (delta A/B `www.` = 0,0000) mais restait
  **partiel pour le CNN** (FPR avec `www.` : 100 % → 5,25 % — le CNN lit les
  caractères bruts, le motif `www.` restait "phishing" pour lui).
- Coût nul sur le rappel : seules 3 URLs de phishing sur 80 218 portent
  `www.` — le phishing réel n'utilise quasi jamais ce préfixe.

**Décision retenue** : remplacer Tranco par une liste de hostnames complets
(type Cisco Umbrella top-1M) comme corpus légitime, pour que le modèle
apprenne la vraie distribution des sous-domaines (`www.`, `mail.`, `docs.`…)
au lieu de la masquer dans le code. Le code reste donc fidèle à la réalité
(`www` est un sous-domaine comme un autre) et la correction se fait là où est
le défaut : dans les données. Après bascule du corpus + réentraînement :
re-passer l'A/B `www.` sur les deux modèles (cible : delta ≈ 0 partout).

Points de vigilance pour la bascule Umbrella (cf. discussion) :

- Umbrella = popularité des requêtes **DNS**, pas légitimité : contient de la
  télémétrie, des NTP pools et des domaines de malware (les botnets génèrent
  beaucoup de DNS). Garder Tranco comme **filtre de vetting** (ne retenir que
  les hostnames dont l'eTLD+1 ∈ Tranco) même s'il n'est plus la source.
- Plafonner les hostnames par eTLD+1 (ex. 5) pour ne pas inonder le corpus
  de `*.google.com` / `*.amazonaws.com`.
- Purger du légitime tout hostname exact présent dans le corpus phishing.
- Fusionner AVANT `data:split` (jamais ajouter à des splits existants — le
  groupement par eTLD+1 protège du leakage train/test seulement si le split
  est refait).

**Fusion exécutée le 2026-07-02** (`tools/ingest-umbrella.ts` ; Tranco
préservé en `train/data/tranco.txt` comme référence de vetting ; sortie =
`train/data/legit.txt`) : sur le top-1M Umbrella — 130 550 junk (`.arpa`…),
2 769 malformés/IP, 47 403 hors vetting Tranco, **216 collisions exactes avec
le corpus phishing**, 453 837 au-delà du cap 5/eTLD+1 → **365 225 hostnames
gardés** (168 222 eTLD+1), dont **54,0 % avec sous-domaine** (9,4 % `www`
seul) — la distribution légitime colle enfin à celle du phishing (68 %).
Points ouverts avant réentraînement : diversité réduite (168k eTLD+1 vs 1M
avec Tranco — option : union Umbrella + registrables Tranco nus, ou cap plus
haut) ; le déséquilibre naturel a quasi disparu (365k légit vs 391k phishing).

**Réentraînement post-Umbrella évalué le 2026-07-02** (`evaluate.py`,
precision ≥ 0.99, test disjoint refait — les chiffres ne sont PAS comparables
aux anciens : c'est le banc qui a changé, l'AUC seule permet la comparaison) :

| modèle | AUC (Tranco→Umbrella) | rappel@p0.99 | seuil | FPR |
|---|---|---|---|---|
| LightGBM | 0.936 → **0.714** | 0.765 → **0.049** | 0.947 | 0.05 % |
| CNN hybride | 0.964 → **0.918** | 0.814 → **0.431** | 0.953 | 0.43 % |

- **Biais www éradiqué** (A/B re-passé) : LightGBM delta moyen +0,025,
  0 franchissement ; CNN delta **négatif** (−0,22 : `www.` rend plus légitime,
  conforme au réel). Corpus train légit : 53,9 % avec sous-domaine (vs 0 %).
- **Les anciens chiffres étaient l'artefact** : sur une distribution réaliste,
  les 19 features agrégées ne séparent presque plus (les hostnames légitimes
  réels — CDN, télémétrie, devices — ont la même forme que le phishing).
  **LightGBM n'est plus viable seul** (rappel système 6,0 %). Le CNN tient
  (AUC 0.918) : rappel système **43,3 %**, precision 0.978 (eval:system,
  n=20k). Le CNN devient le backend par défaut de fait.
- **Nouveaux FP devenus visibles** (le légitime a enfin des sous-domaines) :
  déterministe 219 FP (0,3 % — la remarque majeure 4 `subdomain_brand` est
  maintenant MESURABLE, son correctif monte en priorité) ; blocklist 153 FP
  Bloom (0,2 % — argument concret pour le mode k-anonymity).
- Pistes pour remonter le rappel CNN : union Umbrella + registrables Tranco
  nus (restaure les 832k eTLD+1 perdus), cap `MAX_PER_ETLD1` plus haut,
  plus d'époques (val_AUC montait encore — tâche 5 du CLAUDE.md).

**Union testée le 2026-07-02** (`UNION_TRANCO=0.4` : +332 709 registrables
Tranco absents d'Umbrella, ajoutés en forme `www.X` uniquement — jamais nus —
pour ne pas re-creuser l'écart de sous-domaines) : corpus légit = 697 934
hostnames, **500 931 eTLD+1** (diversité ×3), 75,9 % avec sous-domaine.
Réentraînement complet + validations :

| modèle | AUC | rappel@p0.99 | seuil | eval:system (prec/rappel) |
|---|---|---|---|---|
| LightGBM | 0.720 | 0.047 | 0.944 | 0.923 / 5,8 % |
| CNN hybride | 0.908 | 0.414 | 0.981 | 0.981 / **41,8 %** (n=20k) |

- **A/B `www.` : biais NON recréé** — 0 franchissement sur les deux modèles ;
  delta LightGBM −0,0035, delta CNN **−0,33** (`www.` plaide légitime).
  La crainte « union ⇒ retour du biais » est mesurée infondée avec l'ajout
  en forme www-only.
- **L'union n'apporte rien aux métriques** (CNN 0.918→0.908, dans le bruit
  d'un test set différent) : la diversité ×3 est gratuite mais pas payante.
  Les deux variantes de corpus sont honnêtes ; garder l'union (diversité,
  coût nul) est défendable, revenir à Umbrella seul aussi.
- **Plafond URL honnête atteint** : CNN ~0.91 d'AUC / ~41 % de rappel système
  à haute précision. C'est LE chiffre réel. Les leviers suivants ne sont plus
  dans le corpus : époques CNN (val_AUC 0.9821 montait encore à l'époque 6),
  correctif `subdomain_brand`, k-anonymity, coquille MV3 + blocklist fraîche
  en prod, moteur cert Firefox.
- LightGBM (AUC 0.720, rappel système 5,8 %) : ne porte plus rien —
  candidat à la rétrogradation (fallback) ou au retrait du chemin par défaut.

**Run `EPOCHS=12` (2026-07-02, corpus union)** : val_AUC plafonne à ~l'époque 11
(0.9829). Sur le test disjoint : **AUC 0.919** (vs 0.908), rappel@p0.99
**0.463** (vs 0.414, **+4,9 pts**), seuil 0.991, FPR 0.47 %. Système :
**0.982 / 46,7 %**, FPR 0.9 %. A/B `www.` : 0 franchissement (delta −0,36).
Modèle retenu ; le gain « époques » est épuisé (plateau). Rappel système
honnête ≈ **47 %** — le reste viendra de la blocklist fraîche en prod, du
cert local et des correctifs FP, pas de l'entraînement.

### 4. `lookalike.subdomain_brand` bloque seul des sites légitimes

Severity 0.9 × weight 0.85 = 0,765 ≥ 0,75 : un seul match suffit à bloquer.
Donc `apple.stackexchange.com`, `netflix.fandom.com` ou tout `tesla.*.com`
communautaire sera **bloqué**, puisque le registrable (`stackexchange.com`…)
n'est pas dans la petite liste `legit` de `brands.ts`.

Même angle mort : l'éval ne le voit pas (légitimes = domaines nus).

Mitigations compatibles avec la philosophie du projet :

- exiger un token suspect voisin (comme pour le combosquat) pour atteindre le
  niveau block ; et/ou
- dégrader en `caution` quand le domaine enregistrable figure dans le top
  Tranco (`legit.txt` est déjà sous la main).

C'est un FP embarrassant garanti dès la première semaine d'usage réel.

## Remarques moyennes

- **Marques multi-mots inertes** : `tokenize()` coupe sur `[-_.]`, donc un
  token n'égale jamais `"wells fargo"`, `"bank of america"` ou `"office 365"`.
  L'edit-distance ≤ 1 ne rattrape que les collages à un seul espace
  (`wellsfargo` oui, `bankofamerica` non). Ajouter les formes collées et
  acronymes comme keywords à part entière (`wellsfargo`, `bofa`, `amex`,
  `office365`).
- **Sécurité du handler background à venir** : `ui/warning.js` est propre
  (`textContent` partout), mais le futur service worker devra valider que
  l'`url` de `phishguard:proceed` est bien `http(s):` avant de naviguer
  (jamais `javascript:`/`data:`), et `warning.html` ne devrait pas être dans
  `web_accessible_resources` si le mécanisme de blocage le permet. À ajouter
  aux README plateforme pour ne pas l'oublier.
- **Fraîcheur de la blocklist** : sa valeur en prod est la fraîcheur, or le
  Bloom est construit statiquement depuis des feeds d'exemple. Phase 6 devra
  prévoir un mécanisme d'update (télécharger un Bloom pré-construit depuis un
  serveur n'est *pas* une fuite de navigation — indépendant des sites
  visités — mais mérite une ligne explicite dans la politique privacy).
- **Deux venvs** : `venv/` (465 Mo) et `.venv/` (1,4 Go) coexistent. CLAUDE.md
  dit `.venv` ; `venv/` semble être un doublon à supprimer (~465 Mo récupérés).
- **Incohérence doc/code dans `ml-lookalike.ts`** : le commentaire dit
  « confident-but-alone it reaches caution », mais à p ≳ 0,99 la severity
  atteint ~0,9 × 0,85 = 0,765 > 0,75 → block seul. Soit l'assumer (défendable),
  soit plafonner la severity juste sous le seuil — et aligner le commentaire.
- **Ménage mineur** : `package.json` encore en « Phase 0 foundations » /
  version 0.0.0 ; pas de licence ; `"signin"` en double dans `AFFIX_TOKENS` ;
  pas de lint configuré (avant une review AMO/Chrome Web Store, un ESLint
  strict est un plus).
- **Fold des chiffres agressif** dans `skeleton.ts` (`3→e`, `6→g`, donc
  `"office 365"` → `"office egs"`) : voulu pour `paypa1`, contenu, mais à
  garder en tête si on ajoute des marques à chiffres.

## Ce qu'il ne faut pas toucher

- Le plafond URL est correctement diagnostiqué : les ~8 % de ratés
  structurellement identiques à des sites sains sont bien irréductibles par
  l'URL seule.
- « Zéro requête externe, WHOIS hors périmètre » est le bon arbitrage pour ce
  positionnement.
- Le noisy-OR avec signal unique par moteur évite le double-comptage.
- La stack Bloom / k-anonymity articule bien le spectre privacy/précision.
- Le CNN hybride à 47,5k paramètres / 188 Ko est exactement la bonne taille
  pour une extension — résister à la tentation de le grossir.

## Priorités (révisées après mesure du biais)

1. `git init` + `.gitignore` (aujourd'hui) ;
2. **correctif du biais sous-domaines + réentraînement** (remarque majeure 3,
   mesurée bloquante : FPR ~100 % sur `www.*`) — sans ça, l'usage réel est
   impossible ;
3. coquille MV3 Chrome minimale pour débloquer l'usage réel ;
4. correctif `subdomain_brand` (remarque majeure 4).

Le fossé restant n'est pas dans la qualité du moteur : il est entre « banc
d'essai excellent » et « produit installable ».

---

# Premier usage réel — diagnostic FP/perf (2026-07-04)

Retour utilisateur après branchement de l'extension : beaucoup trop de flags
rouge/orange (ex. `account.proton.me/authorize?...`, `osv5m.github.io`),
toujours « p=1.00 », et navigation ressentie ~5x plus lente. Tout reproduit
sur le vrai moteur. **État : P1 et P3 faits et validés (2026-07-04/05) ; P2 et
P4 à faire ; P5 rétrogradé** (latence ressentie disparue après P3). Repris en
tâche 8 de CLAUDE.md.

## Causes identifiées

1. **Skew train/serve sur la FORME de l'URL (cause n°1).** Le corpus est à
   100 % du `https://<hostname>` nu (`ingest-corpus.ts` préfixe des listes de
   hostnames ; 91 lignes sur 391 569 côté phishing ont un chemin, zéro côté
   légit Umbrella). Le CNN n'a jamais vu `/`, `?`, `&` post-host, mais reçoit
   `rawUrl` complet en prod → hors-distribution, sorties arbitraires saturées.
   Preuve : `https://account.proton.me` → ok 0.00 ; même host +
   `/authorize?app=proton-mail...` → block p=1.00. Même classe de bug que le
   biais www./sous-domaines : invisible au banc (l'éval mange la même
   distribution hostname-only). Le FPR 0,9 % du banc ne dit rien de la
   navigation réelle où presque chaque URL a un chemin.
2. **`osv5m.github.io` = FP « honnête », différent.** Même nu → block p=1.00 :
   « token aléatoire sur suffixe d'hébergement mutualisé » est LE motif
   dominant du corpus (000webhostapp, weeblysite…), et github.io est exclu de
   `popularDomains` (PSL privé). Ne se corrige pas par l'alignement d'entrée.
3. **Le ML seul bloque en rouge** (déjà noté en remarque moyenne, maintenant
   mesuré bloquant) : à p≈1, severity 0.9 × 0.85 = 0.765 > 0.75. Et le seuil
   étant 0.9905, tout flag affiche « p=0.99/1.00 » — symptôme de saturation,
   pas de certitude.
4. **Perf mesurée** : ~19 ms/URL en régime établi (CNN pur-TS domine), 75 ms
   d'init (Node). Firefox = listener BLOQUANT par main_frame : chaque
   navigation paie ~20 ms, chaque hop de redirect aussi, et la 1ʳᵉ après
   endormissement de l'event page paie la ré-init (3,2 Mo d'artefacts). Le
   « 5x » n'est pas expliqué mécaniquement → instrumenter en navigateur.

## Patchs structurels proposés (ordre reco : P1 → P3 → P2 → P4 → P5)

- **P1 — Aligner l'entrée du CNN sur l'entraînement : host seul** ✅ FAIT
  (2026-07-04, validé utilisateur). `mlInputUrl()` dans `ml-lookalike.ts` +
  test d'invariant dans `test/ml.test.ts`. On ne perd rien (aucun signal de
  chemin appris), tue la famille proton, et le seuil calibré au banc redevient
  signifiant en prod. Validation : proton block p=1.00 → ok 0.00, contrôles
  phishing inchangés (la blocklist indexe toujours l'URL complète) ; banc
  inchangé PAR CONSTRUCTION (eval:system n=20k : 0.986 / 46,5 % / FPR 0,7 %,
  identique à la réf. tâche 6). Réentraîner avec chemins = chantier corpus
  séparé, plus tard.
- **P2 — Plafonner le ML seul à caution** (cap severity ~0.8 → sev×weight
  < 0.75). Rouge = déterministe/blocklist/ML corroboré — l'intention d'origine
  du moteur. Chiffrer AVANT/APRÈS via eval:system.
- **P3 — Voie rapide « domaine familier »** ✅ FAIT (2026-07-05, validé
  utilisateur). Registrable ∈ popularDomains (ou allowlist) → suspicion sautée,
  blocklist/kanon tournent toujours (même asymétrie que l'allowlist, aucun
  marqueur sur le verdict) ; `evaluateUrl(..., popularDomains)` 5ᵉ arg,
  branché contrôleur + run-eval + eval-system + warning-preview + build-ext.
  **Leçon mesurée : la popularité seule était naïve** — 1ᵉʳ banc à **−16 pts
  de rappel** : ~19 % du corpus phishing vit sur des registrables populaires
  (85 % sur ~une dizaine d'hébergeurs qui louent leurs sous-domaines mais
  MANQUENT à la section privée du PSL — weebly, 000webhostapp, glitch.me… ;
  UN seul concentrait 60 % de la perte). Correctif = **purge des hébergeurs
  abusés** dans `loadPopularDomains` (2ᵉ arg = feed phishing ; ≥
  `ABUSE_MIN_HOSTS`=10 hosts dans le feed → purgé ; en dessous = abus
  sporadique type google.com compromis → travail de la blocklist full-URL).
  Discipline du feed = celle de la blocklist : éval sur `phishing.train.txt`
  seul (démarrage à froid honnête), prod (build-ext, warning-preview) sur
  `phishing.txt` complet. Bilan net : rappel **~45 %** (−1 pt vs ~46 %),
  **FP légitimes ÷2** (FPR ~0,7 % → ~0,35 %), latence ressentie disparue.
- **P4 — Ne jamais afficher la proba brute** ; detail qualitatif, p en debug. C'est intéressant d'avoir une proba pour que l'user mesure le risque, mais il ne faut évidemment pas toujouts afficher p~=1.00
- **P5 — Perf résiduelle** (rétrogradé 2026-07-05 : latence ressentie disparue
  après P3 — ne rouvrir que si le ressenti revient) : timing par navigation
  derrière PHISHGUARD_DEBUG
  (objectiver le « 5x ») ; mémo verdict par host (moteurs host-level
  seulement — kanon reste par URL, il indexe full-URL/host+path) ; parse CNN
  différé éventuel.

## Résiduel assumé après P1–P4

`osv5m.github.io` restera ORANGE (bannière, allowlistable) — comportement
réellement appris, le corriger plus = corpus ou cas-par-cas (déconseillé).
FPR ~0,9 % sur hosts inconnus = le curseur de calibration prévu pour la
semaine d'usage réel.
