# PhishGuard — contexte projet

Extension anti-phishing **cross-browser** (Chrome MV3 + Firefox), **privacy-first** :
principe directeur = "la navigation normale ne quitte jamais l'appareil". Monorepo
TypeScript strict, ESM NodeNext. Interlocuteur francophone (réponds en français).
Machine : Ubuntu/ThinkPad, `python3` (jamais `python`), venv `.venv`.

## Commandes
- `npm run check` = typecheck + tests + build blocklist + eval. **Doit passer avant de conclure une tâche.**
- `npm test`, `npm run typecheck`, `npm run eval`, `npm run eval:firefox`
- `npm run eval:system` — combiné. Env : `KANON=1` (k-anonymity), `ML_THRESHOLD=`,
  `ML_MODEL=cnn|lightgbm` (backend, **défaut cnn**), `EVAL_LIMIT=` (sous-échantillon
  OBLIGATOIRE en cnn : pur-TS ~17 ms/URL, full 160k ≈ 46 min ; lightgbm = full OK).
- `npm run eval:errors` (analyse d'erreurs), `npm run build:kanon`, `npm run kanon:server`
- Données : `npm run data:split`, `data:prepare` ; pipeline réel : `bash train/run-split-eval.sh`
- UX : `npm run ui:warning-preview -- "<url>" [--allowlisted]` (ou `ALLOWLISTED=1`, immunisé npm) —
  passe l'URL dans le vrai moteur, imprime le `file://…/warning.html?…` à ouvrir (validation manuelle).
- Extension : `npm run build:ext[:chrome|:firefox]` — assemble `dist/<browser>/` chargeable
  (bundle esbuild du background + `ui/` dont `ui/assets/` + `data/` ; prérequis : CNN entraîné +
  `build:kanon` + tranco.txt + phishing.txt). Chargement/permissions : voir `platform/README.md`. `npm run make:icons`.
- Entraînement (`.venv`, `python3`) : `python3 train/train.py` (LightGBM),
  `python3 train/train_cnn.py` (CNN, voir `train/README.md`),
  `MODEL=cnn|lightgbm|both python3 train/evaluate.py` (chiffre décisif, défaut cnn ;
  `run-split-eval.sh` force `MODEL=both` — comparer les deux au même point).

## Architecture
- `core/` browser-agnostic : `normalize.ts` (PSL via tldts + skeleton), `skeleton.ts`
  (punycode + confusables), `distance.ts` (Damerau-Levenshtein/OSA), `brands.ts`
  (marques protégées + lexiques affix/lure + `isKnownLegitDomain`), `bloom.ts`,
  `canonicalize.ts` (clés full/hostPath/host), `score.ts` (noisy-OR ; seuils verdict
  caution 0.4 / block 0.75 / gate 0.35), `orchestrate.ts` (normalize → [BYPASS FAMILIER
  asymétrique : allowlist OU popularDomains] → moteurs ouverts → PORTE PRIVACY → moteurs
  gated → verdict). `types.ts` :
  `Engine.bypassableByAllowlist` (requis), `Verdict.userAllowlisted?`, interface `Allowlist`.
- `core/engines/` : `lookalike.ts` (déterministe, court-circuite known-legit ;
  `subdomain_brand` = matrice populaire×indice, cf. Décisions ; `popularDomains` injecté),
  `ml-lookalike.ts` (court-circuite known-legit ; `mlInputUrl` = host seul au CNN), `blocklist.ts`
  (Bloom, mayLeakData=false — banc/dev), `blocklist-kanon.ts` (**défaut PROD**), `cert.ts`
  (gated), `index.ts` (factory `buildEngines` ; `deps.kanon` prioritaire sur le Bloom).
  `separator-swap.ts` = **DÉSACTIVÉ** (voir Tâches).
- `core/lookalike/features.ts` : **19 features** (dont `risky_tld`), `FEATURE_NAMES` = ordre
  figé. SEUL endroit où les features sont calculées.
- `core/ml/` : `tree-model.ts` (évaluateur LightGBM pur-TS + interface
  `Classifier.predict(features, url?)`), `char-encoding.ts` (URL → indices caractères pour
  le CNN, miroir de `train/char_encoding.py`), `cnn-model.ts` (évaluateur CNN hybride pur-TS).
- `core/kanon/` : `hash.ts`, `confirmer.ts` (`LocalConfirmer` offline / `HttpConfirmer`
  backend `/v1/hashes?prefix=`), `blocklist-kanon.ts`, `artifacts.ts` (JSON parsés →
  `EngineDeps.kanon` ; browser-agnostic, le chargement reste au caller).
- `platform/` — **RÉF = `platform/README.md`** (contrat de messages, états, recettes d'ajout
  de feature ; À LIRE avant de toucher l'extension). `shared/` : `background.ts`
  (**`BackgroundController`** testé : verdicts par onglet, bypass `proceed` one-shot,
  suppression « back », messages `phishguard:*`) ; `load-deps.ts` (`DATA_PATHS` + artefacts
  `data/` → `EngineDeps`) ; `webext.ts` (typage WebExt minimal + adapter + listeners communs,
  glue sans logique) ; `user-allowlist.ts` (`UserAllowlist` : miroir mémoire Set +
  `browser|chrome.storage.local`, resync `onChanged`, `has()` synchrone, API has/add/remove/list ;
  sans navigateur → pur-mémoire) ; `warning.ts` (glue interstitiel testable :
  `pickPrimarySignal`/`reasonText`/`buildWarningUrl`) ; `surface.ts` (glue bannière/popup/badge :
  `badgeForVerdict`/`verdictReason`/`surfaceQuery`) — tous CONSOMMENT le `Verdict` ;
  `onnx-classifier.ts`/`onnx-cnn-classifier.ts` (backends onnxruntime-web, NON embarqués v1).
  `chrome|firefox/background.ts` = entrées minces bundlées par build-ext (Chrome :
  `webNavigation.onCommitted`+`tabs.update` ; Firefox : `onHeadersReceived` bloquant +
  `getSecurityInfo`→`LocalCertSource`). `ui/` HORS typecheck (rendu brut : `warning.{html,js}`
  interstitiel, `banner.js`+`banner-demo.html` bannière caution, `popup.{html,js}` ;
  guide designer = `ui/README.md`).
- `tools/` : build-blocklist, gen-dataset, ingest-corpus (`BALANCE=0` = déséquilibré),
  ingest-umbrella (Umbrella top-1M → legit.txt : vetting Tranco, cap 5/eTLD+1, purge collisions
  phishing, `UNION_TRANCO=0.4` = +40 % des Tranco absents en forme www. uniquement),
  split-corpus, extract-features, build-kanon, kanon-server, eval-system, error-analysis.
- `train/` : train.py + evaluate.py (LightGBM) ; train_cnn.py + char_encoding.py (CNN) ;
  run-split-eval.sh. `eval/`, `test/`, `ui/` (Phase 5).

## Décisions clés (NE PAS casser)
- **Features calculées UNIQUEMENT en TS** → le CSV d'entraînement et l'inférence partagent
  le code. Aucune réimplémentation Python des features.
- **Deux/trois backends, UN modèle, tous recoupés.** LightGBM : ONNX (navigateur) + TreeModel
  pur-TS (eval/fallback) ; `train.py` vérifie LightGBM ≡ ONNX ≡ traversal-TS. CNN (concurrent
  derrière la même interface `Classifier`, LightGBM reste) : PyTorch → ONNX + `CnnModel` pur-TS ;
  `train_cnn.py` vérifie PyTorch ≡ ONNX, `test/cnn-model.test.ts` vérifie CnnModel ≡ PyTorch.
  **CNN = backend PAR DÉFAUT partout** (2026-07 : `loadModel`, `eval:system`, `evaluate.py`,
  `warning-preview` — qui charge aussi le ML) ; LightGBM = fallback opt-in (`ML_MODEL=lightgbm`).
- **Encodage caractère du CNN défini UNE fois** (`char-encoding.ts` ≡ `char_encoding.py`,
  prouvé par `test/cnn-encoding.test.ts`) : vocab figé, `L=128`, **lowercase ASCII-only**
  (le casefolding Unicode diverge entre JS et Python — piège réel). Troncature en gardant le
  début (host) + right-pad.
- **Standardisation des 19 features HORS du graphe** (dans les wrappers, stats dans
  `cnn_meta.json`), identique des deux côtés.
- **Éval honnête** = split GROUPÉ par domaine enregistrable (`split-corpus.ts`), blocklist
  construit sur le TRAIN seul, assets bigrammes du TRAIN réutilisés sur le test (`ASSETS_IN`).
- **Corpus légitime = hostnames RÉELS avec sous-domaines** (Umbrella via `ingest-umbrella.ts` ;
  Tranco ne sert plus que de filtre de vetting, `train/data/tranco.txt`). JAMAIS une liste de
  registrables nus seule (→ biais "sous-domaine ⇒ phishing", cf. Résultats). Toute fusion se
  fait AVANT `data:split`. Garde-fou après CHAQUE réentraînement : A/B `www.` sur légitimes
  nus du test → delta ≈ 0, zéro franchissement du seuil déployé, sur les DEUX modèles.
- **Privacy** : métrique = fuites sur sites LÉGITIMES uniquement (0 % visé), gated en CI.
  Porte de suspicion : un domaine anodin n'atteint jamais un moteur qui touche le réseau.
- **Blocklist** indexe full-URL/host+path ET host nu (compromis sur sites légit piratés).
  Bloom = 0 faux négatif, ~0,1 % faux positifs. k-anonymity = correctif 0-FP : le client
  expédie un PRÉFIXE de hash (pas l'URL), confirmation exacte locale.
- **Allowlist utilisateur = bypass ASYMÉTRIQUE** (Phase 5.1, par eTLD+1). Un domaine approuvé
  court-circuite les moteurs de SUSPICION (`bypassableByAllowlist=true` : lookalike, ml,
  cert) mais JAMAIS les moteurs de CERTITUDE (blocklist/kanon, `=false`). Match blocklist
  malgré l'allowlist → `block` + `verdict.userAllowlisted=true` (l'UI explique). L'utilisateur
  peut taire une DEVINETTE, jamais un fait AVÉRÉ. 100 % local. Injectée dans `evaluateUrl`
  (4ᵉ arg optionnel) : non fournie en éval/tests → flux identique, chiffres inchangés.
- **`subdomain_brand` = matrice deux axes** (tâche 6, 2026-07) : block (0.9×0.85) exige
  registrable INCONNU **et** indice de tromperie (sibling suspect ou pseudo-TLD après la
  marque, `PSEUDO_TLDS` élargie ccTLD/gTLD — mesurée +33 % de blocks nets) ; populaire sans
  indice → silence (info 0.15×0.5, apple.stackexchange.com) ; entre les deux → caution
  0.6×0.8 = 0.48, corroborable en block par le ML (noisy-OR). « Populaire » =
  `EngineDeps.popularDomains` = Tranco top-100k **moins les suffixes PSL privés**
  (`loadPopularDomains` — webflow.io & co louent leurs sous-domaines, abus phishing mesuré)
  **moins les hébergeurs abusés** (purge P3, cf. bullet voie rapide) ;
  la liste embarquée en prod doit être buildée avec le même filtre.
- **Blocklist prod = k-anonymity par défaut** (tâche 6) : `EngineDeps.kanon` (construit via
  `core/kanon/artifacts.ts`) prioritaire sur le Bloom dans `buildEngines` — un FP blocklist
  est in-silençable (asymétrie allowlist) donc 0 FP requis. Bloom = banc/dev seulement.
  L'ÉVAL reste Bloom par défaut (comparabilité), `KANON=1` inchangé ; `ui:warning-preview`
  reflète la prod (kanon si `dist/kanon/` existe → `npm run build:kanon`).
- **Cert** : Firefox lit le cert en local (zéro fuite) via `getSecurityInfo` dans le listener
  bloquant — cache rempli AVANT `evaluateUrl`, faits dispo pour la navigation courante.
  Chrome : **AUCUN cert source** (`NullCertSource`) — le chemin CT logs (crt.sh) serait une
  requête externe, exclu par « zéro requête externe » ; `ct-source.ts` reste un parseur testé
  si la décision est un jour revue (et resterait gated). Firefox plus capable que Chrome.
- **Extension branchée = contrôleur partagé** (2026-07) : `platform/shared/background.ts`
  testé (verdicts/onglet, bypass `proceed` one-shot, suppression « back » anti-boucle Chrome,
  messages) ; entrées minces — Chrome `webNavigation.onCommitted`+`tabs.update` (flash bref,
  plafond MV3), Firefox `onHeadersReceived` bloquant (`redirectUrl`, zéro flash, rien en
  historique). ML embarqué = **CnnModel pur-TS** (~17 ms/URL suffit ; onnxruntime-web ≈ 10 Mo
  de wasm + offscreen = optimisation future) ; blocklist = kanon LOCAL ; `popular-domains.json`
  généré au build via `loadPopularDomains` (même filtre que l'éval). **Fail-open** : init
  cassée ⇒ navigation jamais bloquée (console loud). **État mémoire du contrôleur = perdable
  sans danger** (règle SW MV3) ; durable ⇒ storage (pattern allowlist). Pièges esbuild réglés
  dans build-ext : `define` de `process.env.PHISHGUARD_DEBUG`, `node:crypto` external, iife.
- **Signaux hors-URL = "zéro requête externe, JAMAIS"** (choix tranché) : seulement cert local
  (Firefox), schéma HTTP/HTTPS, et bases locales. **WHOIS hors périmètre** (fuite). Pas de
  modèle de réputation entraîné (données périssables : un phishing meurt en heures/jours).
  Tout signal cert reste **corroboratif/gated, jamais bloquant seul** (Let's Encrypt rend
  "cert récent / HTTPS valide" faible : tout site neuf légitime en a un).
- **Entrée ML = host seul** (2026-07-04, `mlInputUrl` dans `ml-lookalike.ts`) : le corpus
  d'entraînement est du `https://<hostname>` nu (91 chemins sur 391k lignes phishing, zéro côté
  légit) → passer `rawUrl` complet au CNN était HORS-DISTRIBUTION : sorties saturées p≈1 sur des
  légitimes à cause du seul chemin/query (`account.proton.me/authorize?…` → block). Découvert au
  premier usage réel, INVISIBLE au banc (éval hostname-only — même classe de bug que le biais
  www./sous-domaines). Le classifieur reçoit `https://` + hostname, exactement la forme
  d'entraînement (test d'invariant dans `test/ml.test.ts`) ; la blocklist, elle, indexe toujours
  l'URL complète. Si le corpus inclut un jour des chemins, changer `mlInputUrl` dans le MÊME
  commit que le réentraînement. Analyse complète + patchs restants P2-P5 : `remarques.md`
  section 2026-07-04.
- **Voie rapide « domaine familier » = P3** (2026-07-05) : registrable ∈ `popularDomains`
  (ou allowlisté) → `evaluateUrl` (5ᵉ arg optionnel) saute les moteurs de SUSPICION ;
  blocklist/kanon tournent TOUJOURS (même asymétrie que l'allowlist) ; aucun marqueur sur le
  verdict (un ok familier = ok ordinaire). Branché partout : `ControllerDeps.popularDomains`,
  `run-eval`/`eval-system` (le banc reflète la prod), warning-preview, build-ext. **La
  popularité seule était naïve : −16 pts de rappel** (~19 % du corpus phishing vit sur des
  registrables populaires, 85 % sur ~une dizaine d'hébergeurs hors PSL privé, UN seul = 60 %
  de la perte) → **purge des hébergeurs abusés** dans `loadPopularDomains` (2ᵉ arg = feed
  phishing ; ≥ `ABUSE_MIN_HOSTS`=10 hosts dans le feed → purgé ; en dessous = abus sporadique,
  travail de la blocklist full-URL). Discipline du feed = celle de la blocklist : éval sur
  `phishing.train.txt` seul, prod (`build-ext`, warning-preview) sur `phishing.txt` complet.
  Bilan net : rappel ~45 % (−1 pt), **FP légitimes ÷2** (FPR ~0,35 %), latence ressentie
  disparue (P5 rétrogradé).

## Invariants (règles dures)
- Réponds en français. `python3`, jamais `python`. `npm run check` doit passer avant de conclure.
- Ne JAMAIS réintroduire de skew train/serve (features en TS uniquement ; encodage CNN défini
  une fois ; entrée ML = host seul via `mlInputUrl`, la forme exacte du corpus).
- Ne pas faire fuiter de données sur les sites légitimes.
- **Allowlist : ne JAMAIS en exempter le blocklist** (asymétrie), ne jamais rendre `has()`
  asynchrone, ne jamais l'injecter dans `eval/` (chiffres d'éval doivent rester identiques).
- **Ajouter une feature = l'ajouter à `FEATURE_NAMES` (ordre figé) ET réentraîner** (sinon désalignement).
  Garder les features faibles-mais-positives (ne retirer que si elles nuisent ou alourdissent).
- **SEUIL : il n'est PAS dans le modèle.** Il se recalcule à chaque réentraînement.
  `evaluate.py` le calcule (precision ≥ 0.99, rappel max) et l'ÉCRIT dans `*_meta.json` ;
  une seule source de vérité, aucun seuil en dur. **Comparer deux modèles TOUJOURS au même
  point (precision ≥ 0.99 via evaluate.py)** — jamais sur le "current", jamais sur le compteur
  de ratés (qui dépend du seuil). L'AUC est la seule métrique indépendante du seuil.
- **Validation comportementale obligatoire** : tout moteur de détection se juge sur
  `eval:system` (volume réel, faux positifs sur 80k légitimes) — PAS sur les tests unitaires
  seuls, PAS sur "ça passe". Reporter les chiffres AVANT/APRÈS.
- `EVAL_LIMIT` sous-échantillonne par PAS RÉGULIER (le dataset est trié phishing→légit ;
  first-N donnerait une seule classe).
- CNN — pièges entraînement : `BALANCE=0` obligatoire pour le jeu déséquilibré ; export
  `torch.onnx.export(dynamo=False)` (exporteur legacy → graphe compatible onnxruntime-web).

## Résultats réels (corpus 2026-07 : 391k phishing PhishTank-like ; légit = Umbrella top-1M
vetté Tranco + union Tranco en www. — 698k hostnames, 54-76 % AVEC sous-domaine ; test disjoint)
- **HISTOIRE CRITIQUE (ne pas re-tomber dedans)** : l'ancien corpus légit (Tranco = registrables
  NUS, 0 % de sous-domaines vs 68 % côté phishing) faisait apprendre "sous-domaine ⇒ phishing" :
  un simple `www.` poussait le FPR légitime à ~100 % (delta proba médian +0,84) — extension
  inutilisable en usage réel, invisible au banc (même distribution train/test). Les anciens
  chiffres (AUC 0.936/0.964, rappels 0.765/0.814, "subdomain_depth domine 10×") étaient CET
  artefact. Historique complet + mesures dans `remarques.md`.
- **LightGBM** (19 features) : AUC **0.720** ; à precision 0.99 → seuil ~0.944, rappel **0.047**.
  Sur distribution réaliste les features agrégées ne séparent plus (les hostnames légit réels —
  CDN, télémétrie — ont la même FORME que le phishing). **Ne porte plus rien** (rappel système
  5,8 %) : rétrogradé **fallback opt-in** (fait, 2026-07 — le CNN est le défaut partout).
- **CNN hybride** (~47,5k params, ONNX 188 Ko, **EPOCHS=12** — plateau val_AUC à ~11) :
  AUC **0.919** ; à precision 0.99 → seuil ~0.991, rappel **0.463**. **Seul backend ML viable**
  (il lit les caractères, signal lexical réel).
- **Système combiné** (eval:system) : LightGBM 0.923 / 0.058 ; CNN **0.982 / 0.467**, FPR 0.9 %.
  Déterministe ~3,5 %, blocklist ~0 sur test disjoint (normal, sa valeur = fraîcheur en prod).
- **Plafond URL honnête** : CNN ~0.92 d'AUC / ~47 % de rappel système à haute précision, quel que
  soit le corpus honnête (union vs Umbrella seul : équivalent) ; le gain « époques » est épuisé.
  Leviers restants : blocklist fraîche en prod, cert local, correctifs FP — pas une feature de plus.
- **FP subdomain_brand corrigés** (tâche 6) : FP block ~106 → **7** sur 80k légitimes (le
  reliquat = infra DNS jamais naviguée, akadns.net/fastly-edge) ; FP déterministes flagués
  221 → 171 ; système CNN inchangé (0.986 / 46,5 %, n=20k). Coût : 249 phishing dédouanés
  (hébergeurs populaires hors PSL sans indice, weeblysite/surge/filesusr). FP Bloom réels
  ~0,2 % → k-anonymity par défaut en prod (fait). **Reliquat FP block = ~90 typosquats**
  pré-existants : domaines réels de marques hors `brands.legit` (googlemail.com,
  microsoftonline.cn, office365.cn, accounts.google.de…), cross-marque stream≈steam,
  optum≈optus, correios≈correos, et fold `3→e` agressif (app3→appe≈apple) — cf. Tâches.

## Tâches à venir
1. **Strate 1 — enrichir le moteur cert (Firefox)** : âge du cert + émetteur/auto-signé, règles
   DÉTERMINISTES, signal **corroboratif/gated jamais bloquant seul**, zéro requête. Test crucial :
   cert récent Let's Encrypt sur site banal → ne bloque RIEN. (Non mesurable en offline : le cert
   se lit en direct sur site vivant → validation par usage réel.)
2. **Phase 5 — UX** ✅ (voir `phase5-tasks.md`) : 5.1 allowlist + bypass asymétrique, 5.2
   interstitiel de blocage, 5.3 bannière `caution` + popup + badge — tous faits, et le moteur
   est BRANCHÉ à l'UI (cf. Fait ; `platform/README.md`). Reste (post-phase, cf. fin de
   `phase5-tasks.md`) : usage réel ~1 semaine → calibrer seuils `caution`/ML selon ressenti,
   décider ce qui mérite du polish en Phase 6.
3. **Phase 6 — distribution** : Chrome Web Store + AMO, permissions minimales, politique privacy
   explicite ("aucune donnée de navigation ne quitte la machine"). **Arbitrage blocklist
   (analysé 2026-07, reco : kanon LOCAL, PAS de serveur applicatif)** : FP Bloom ~0,2 % =
   1 site légitime sur ~500 banni à vie in-silençable (asymétrie) → confirmation exacte requise ;
   MAIS elle s'obtient en local : hashes binaires tronqués 8 o ≈ 8 Mo/1M clés, ~1,5-3 Mo avec
   fenêtre de fraîcheur 30-60 j (un phishing meurt en heures/jours) — format compact à builder
   en Phase 6 (buckets actuels = JSON hex). Updates via hébergement STATIQUE (nécessaire de
   toute façon pour la fraîcheur, Bloom compris ; pas une fuite : indépendant de la navigation).
   `HttpConfirmer` (préfixes seuls, ~4-10 Mo client) n'apporte rien à cette échelle : option
   future si le feed dépasse plusieurs millions d'entrées.
4. (Optionnel) Réactiver `separator-swap` si corpus dédié dispo. Règle prête : préfixe avant le
   1er tiret ∈ `SUBDOMAIN_PREFIXES`, domaine swappé ∈ `legit.txt` complet, original non légitime.
   Désactivé car rappel 0 % sur PhishTank (cible = universités/hôpitaux, absents du corpus).
5. ✅ CNN `EPOCHS=12` fait (2026-07 : +4,9 pts rappel, plateau atteint — ne pas pousser plus loin).
6. ✅ Correctifs FP tâche 6 faits (matrice `subdomain_brand` + k-anonymity défaut prod, cf.
   Décisions et Fait).
7. Correctifs FP restants (découverts en mesurant la tâche 6, ~90 FP block typosquat) :
   compléter `brands.legit` avec les domaines réels des marques (googlemail.com, google ccTLD,
   microsoftonline.cn, office365.cn…) — le plus rentable ; réfléchir aux cross-marques à
   distance 1 (stream≈steam, optum≈optus, correios≈correos : vraies entreprises distinctes)
   et au fold `3→e` (app3→appe≈apple).
8. **Retours premier usage réel** (diagnostic complet : `remarques.md` 2026-07-04 ; P1 ✅ et
   P3 ✅ cf. Décisions/Fait) : **P2** plafonner le ML seul à `caution` (cap severity ~0.8 →
   sev×weight < 0.75 ; rouge = déterministe/blocklist/ML corroboré — l'intention d'origine
   du moteur) ; **P4** ne jamais afficher la proba brute (detail qualitatif, p en debug) ;
   **P5 RÉTROGRADÉ** (latence ressentie disparue après P3 — ne rouvrir l'instrumentation
   `PHISHGUARD_DEBUG`/mémo verdict par host que si le ressenti revient). Résiduel assumé
   après P2 : `osv5m.github.io` & co (token aléatoire sur hébergeur mutualisé) passent en
   orange allowlistable, pas mieux sans nouveau corpus.

## Fait (ne pas refaire)
Phases 0-3 ✅ | Phase 4 LightGBM ✅ | Phase 4b CNN hybride ✅ | feature `risky_tld` ✅ |
biais sous-domaines diagnostiqué (A/B www.) + migration corpus Umbrella/union + réentraînement ✅
(2026-07, cf. `remarques.md` ; strip `www` dans normalize.ts testé puis ANNULÉ — correction par
les données, pas par le code) |
k-anonymity + backend réf ✅ | seuil auto-recalé par evaluate.py ✅ | separator-swap codé puis
désactivé ✅ | analyse d'erreurs ✅ | Phase 5.1 allowlist + bypass asymétrique ✅ (core +
`platform/shared/user-allowlist.ts`, éval inchangée) | Phase 5.2 interstitiel de blocage ✅
(`platform/shared/warning.ts` testé + `ui/warning.{html,js}` bruts + `ui:warning-preview`) |
Phase 5.3 bannière caution + popup + badge ✅ (`platform/shared/surface.ts` testé + `ui/banner.js`,
`popup.{html,js}` bruts ; seuil caution repérable dans `score.ts` ; content-script sans lecture DOM) |
tâche 6 correctifs FP ✅ (2026-07 : matrice `subdomain_brand` populaire×indice, `PSEUDO_TLDS`
élargie validée par A/B, `popularDomains` Tranco 100k − suffixes PSL privés ; k-anonymity défaut
prod via `EngineDeps.kanon`/`artifacts.ts`, warning-preview en kanon ; FP block subdomain_brand
~106→7, CNN système inchangé — validé manuellement) | CNN backend par défaut ✅ (2026-07 :
`loadModel`/`eval:system`/`evaluate.py` défaut cnn, `run-split-eval.sh` en `MODEL=both` + python3,
warning-preview charge le ML ; LightGBM = fallback `ML_MODEL=lightgbm` ; `npm run check` inchangé) |
moteur branché à l'UI ✅ (2026-07 : `BackgroundController` partagé + `load-deps`/`webext` +
entrées chrome/firefox + manifests + build-ext esbuild+data ; 21 tests neufs, smoke du bundle réel
OK ; doc de câblage = `platform/README.md` ; validé manuellement sur Firefox — block, orange via
`npm run serve:caution`, et corroboration cert réelle observée : cert auto-signé ⇒ block) |
bannière : ✕ = affichage courant SEULEMENT, réapparaît à chaque chargement, silence durable =
allowlist uniquement ✅ (décision utilisateur 2026-07-04 — ne pas réintroduire de mémoire de
dismissal, cf. `ui/banner.js`) | P1 entrée ML host-only ✅ (2026-07-04 : `mlInputUrl` + test
d'invariant, cf. Décisions ; FP « chemin/query » du premier usage réel corrigés — proton
block p=1.00 → ok 0.00, contrôles phishing inchangés ; banc inchangé PAR CONSTRUCTION :
eval:system n=20k = 0.986 / 46,5 % / FPR 0,7 % identique à la réf. tâche 6 ; validé
manuellement en usage réel) | P3 voie rapide domaine familier ✅ (2026-07-05 :
`evaluateUrl(..., popularDomains)` 5ᵉ arg + purge hébergeurs abusés `ABUSE_MIN_HOSTS=10`
dans `loadPopularDomains`, branchée contrôleur/run-eval/eval-system/warning-preview/build-ext
+ tests orchestrate/background/load-legit ; naïf = −16 pts de rappel (un hébergeur = 60 %),
après purge rappel ~45 % (−1 pt) et FP ÷2, latence ressentie disparue — validé en usage
réel ; au passage : build-kanon sans `Math.max(...spread)` (débordement de pile sur feed
réel), assets UI regroupés dans `ui/assets/` copiés par build-ext).
