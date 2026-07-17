# PhishGuard — contexte projet

Extension anti-phishing **cross-browser** (Chrome MV3 + Firefox), **privacy-first** :
principe directeur = "la navigation normale ne quitte jamais l'appareil". Monorepo
TypeScript strict, ESM NodeNext. Interlocuteur francophone (réponds en français).
Machine : Ubuntu/ThinkPad, `python3` (jamais `python`), venv `.venv`.

**Carte de la doc** (une maison par sujet, pas de journal séparé) : ce fichier =
contrat (décisions, invariants, chiffres de référence, tâches) ; `README.md` =
vitrine/tour du projet ; `core/kanon/README.md` = TOUT le sous-système blocklist ;
`platform/README.md` = TOUT le câblage extension ; `train/README.md` = pipeline
d'entraînement ; `ui/README.md` = guide du designer (carte « changer X → éditer Y ») ;
**`store/README.md` = TOUT le dépôt sur les stores** (paquet, zip des sources, textes des
fiches, justifications de permissions, notes aux relecteurs, checklist de publication) ;
`PRIVACY.md` = politique de confidentialité PUBLIQUE (fr+en, à héberger à une URL).

## Commandes
- `npm run check` = typecheck + tests + build blocklist + eval. **Doit passer avant de conclure une tâche.**
- `npm test`, `npm run typecheck`, `npm run eval`, `npm run eval:firefox`
- `npm run eval:system` — combiné. Env : `KANON=1` (k-anonymity), `ML_THRESHOLD=`,
  `ML_MODEL=cnn|lightgbm` (backend, **défaut cnn**), `SEVERITY=low|medium|high`
  (mode Protection, défaut medium = chiffres de référence), `EVAL_LIMIT=` (sous-échantillon
  OBLIGATOIRE en cnn : pur-TS ~17 ms/URL, full 160k ≈ 46 min ; lightgbm = full OK).
- `npm run eval:errors` (analyse d'erreurs), `npm run kanon:server`
- **Blocklist (source, fraîcheur, audit) : RÉF = `core/kanon/README.md`** — la source =
  union(`train/data/phishing.txt`,
  **`train/data/feeds-extra/*.txt`** = ajouts manuels, inclus d'office) − domaines morts.
  (`compromised_url.csv` RETIRÉ 2026-07-09 : qualité médiocre, citait des sites légitimes —
  Dropbox, Google Drive… ; cf. `core/kanon/README.md` §7.)
  Alive-check = `npm run kanon:alive` (DoH Cloudflare, `tools/alive-check.ts`),
  **INCRÉMENTAL par défaut** (cache `train/data/alive-cache.tsv` : seuls les hôtes
  jamais vus sont résolus ; `FULL=1` = re-check complet sur commande, seul chemin de
  résurrection d'un `dead`) → `npm run build:kanon` (**JAMAIS sans `FEED_FILE`** — le
  défaut écraserait l'artefact réel avec les feeds d'exemple) ; `npm run kanon:audit`
  = audit/cure. Commandes exactes : README §8bis.
- Données : `npm run data:split`, `data:prepare` ; pipeline réel : `bash train/run-split-eval.sh`
- Corpus URL (CNN URL, cf. Tâches) : `npm run data:url:purge` (registrables phishing)
  puis `python3 train/ingest_cc_urls.py` (légit URLs depuis Common Crawl, ~4-5 h débridé,
  reprennable shard par shard ; **CC bride l'IP après ~10 Go → le script refuse de tourner
  bridé, relancer la même commande plus tard** ; doc = `train/README.md` « URL-level
  corpus » + en-tête du script). Ensuite : `npm run data:url:split` (split groupé coordonné
  avec la famille hostname) puis `bash train/run-url-train.sh` (~4 h, terminal utilisateur :
  ingest + features + entraînement `cnn_url_*` L=256 + éval — doc = `train/README.md`
  « Split + training (URL family) »).
- UX : `npm run ui:warning-preview -- "<url>" [--allowlisted]` (ou `ALLOWLISTED=1`, immunisé npm ;
  `SEVERITY=low|medium|high` = mode Protection) — passe l'URL dans le vrai moteur (kanon + CNN
  comme la prod), imprime le `file://…/warning.html?…` à ouvrir (validation manuelle).
  `npm run serve:caution` = bannière caution sur une vraie page locale (cf. `platform/README.md`).
- Extension : `npm run build:ext[:chrome|:firefox]` — assemble `dist/<browser>/` chargeable
  (bundle esbuild du background + `ui/` dont `ui/assets/` + `data/` ; prérequis : CNN entraîné +
  `build:kanon` + tranco.txt + phishing.txt). Chargement/permissions : voir `platform/README.md`.
  (`npm run make:icons` : périmé vs `ui/assets/`, cf. `ui/README.md`.)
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
  `url-lure.ts` (déterministe, leurres STRUCTURELS d'URL : userinfo `@`, IP littérale,
  redirection embarquée, port exotique — cf. Décisions « Leurres d'URL » ; `LURE=0` au banc),
  `ml-lookalike.ts` (court-circuite known-legit ; `mlInputUrl` = host seul au CNN ; detail =
  percentile du logit vs phishing du banc, jamais p brut — cf. Décisions P4), `ml-url.ts`
  (CNN URL corroboratif : URL de navigation telle quelle + garde de forme `mlUrlInput`,
  weight 0,8 = jamais rouge seul — cf. Décisions « CNN URL »), `blocklist.ts`
  (Bloom, mayLeakData=false — banc/dev), `blocklist-kanon.ts` (**défaut PROD**), `cert.ts`
  (gated), `index.ts` (factory `buildEngines` ; `deps.kanon` prioritaire sur le Bloom).
  `separator-swap.ts` = **DÉSACTIVÉ** (voir Tâches).
- `core/lookalike/features.ts` : **19 features** (dont `risky_tld`), `FEATURE_NAMES` = ordre
  figé. SEUL endroit où les features sont calculées.
- `core/ml/` : `tree-model.ts` (évaluateur LightGBM pur-TS + interface
  `Classifier.predict(features, url?)`), `char-encoding.ts` (URL → indices caractères pour
  le CNN, miroir de `train/char_encoding.py`), `cnn-model.ts` (évaluateur CNN hybride pur-TS).
- `core/kanon/` — **RÉF = `core/kanon/README.md`** (format `kanon.bin`, sources,
  build/rafraîchissement, vetting, cure, override ; À LIRE avant de toucher la blocklist).
  `hash.ts`, `confirmer.ts`, `blocklist-kanon.ts` (+ `PrefixSet`, plancher confirmation 8 o),
  `binary.ts` (codec `kanon.bin`, recherche binaire en place), `artifacts.ts` (artefacts
  parsés → `EngineDeps.kanon` ; browser-agnostic, le chargement reste au caller).
- `platform/` — **RÉF = `platform/README.md`** (contrat de messages, états, recettes d'ajout
  de feature ; À LIRE avant de toucher l'extension). `shared/` : `background.ts`
  (**`BackgroundController`** testé), `load-deps.ts` (`DATA_PATHS` + artefacts `data/` →
  `EngineDeps`), `webext.ts` (glue sans logique), `user-allowlist.ts` (2 niveaux, `has()`
  synchrone), `warning.ts` (glue interstitiel testable), `surface.ts` (glue
  bannière/popup/badge) — tous CONSOMMENT le `Verdict` ; `onnx-classifier.ts`/
  `onnx-cnn-classifier.ts` (backends onnxruntime-web, NON embarqués v1).
  `chrome|firefox/background.ts` = entrées minces bundlées par build-ext.
  `ui/` HORS typecheck (rendu brut : `warning.{html,js}` interstitiel, `banner.js` bannière
  caution, `popup.{html,js}` ; guide designer = `ui/README.md`).
- `tools/` : build-blocklist + build-kanon (+ `feed-vetting.ts` partagé), alive-check
  (DoH), kanon-audit, kanon-server, build-ext, warning-preview, serve-caution,
  gen-dataset, ingest-corpus (`BALANCE=0` = déséquilibré), ingest-umbrella
  (Umbrella top-1M → legit.txt : vetting Tranco, cap 5/eTLD+1, purge collisions
  phishing, `UNION_TRANCO=0.4`), split-corpus, extract-features, eval-system,
  error-analysis.
- `train/` : train.py + evaluate.py (LightGBM) ; train_cnn.py + char_encoding.py (CNN) ;
  run-split-eval.sh. `eval/`, `test/`.

## Décisions clés (NE PAS casser)
- **Features calculées UNIQUEMENT en TS** → le CSV d'entraînement et l'inférence partagent
  le code. Aucune réimplémentation Python des features.
- **Deux/trois backends, UN modèle, tous recoupés.** LightGBM : ONNX (navigateur) + TreeModel
  pur-TS (eval/fallback) ; `train.py` vérifie LightGBM ≡ ONNX ≡ traversal-TS. CNN (concurrent
  derrière la même interface `Classifier`) : PyTorch → ONNX + `CnnModel` pur-TS ;
  `train_cnn.py` vérifie PyTorch ≡ ONNX, `test/cnn-model.test.ts` vérifie CnnModel ≡ PyTorch.
  **CNN = backend PAR DÉFAUT partout** (`loadModel`, `eval:system`, `evaluate.py`,
  `warning-preview`) ; LightGBM = fallback opt-in (`ML_MODEL=lightgbm`).
- **Encodage caractère du CNN défini UNE fois** (`char-encoding.ts` ≡ `char_encoding.py`,
  prouvé par `test/cnn-encoding.test.ts`) : vocab figé, `L=128`, **lowercase ASCII-only**
  (le casefolding Unicode diverge entre JS et Python — piège réel). Troncature en gardant le
  début (host) + right-pad.
- **Standardisation des 19 features HORS du graphe** (dans les wrappers, stats dans
  `cnn_meta.json`), identique des deux côtés.
- **Éval honnête** = split GROUPÉ par domaine enregistrable (`split-corpus.ts`), blocklist
  construite sur le TRAIN seul, assets bigrammes du TRAIN réutilisés sur le test (`ASSETS_IN`).
- **Corpus légitime = hostnames RÉELS avec sous-domaines** (Umbrella via `ingest-umbrella.ts` ;
  Tranco ne sert plus que de filtre de vetting, `train/data/tranco.txt`). JAMAIS une liste de
  registrables nus seule (→ biais "sous-domaine ⇒ phishing", cf. Résultats). Toute fusion se
  fait AVANT `data:split`. Garde-fou après CHAQUE réentraînement : A/B `www.` sur légitimes
  nus du test → delta ≈ 0, zéro franchissement du seuil déployé, sur les DEUX modèles.
- **Privacy** : métrique = fuites sur sites LÉGITIMES uniquement (0 % visé), gated en CI.
  Porte de suspicion : un domaine anodin n'atteint jamais un moteur qui touche le réseau.
- **Blocklist = moteur de CERTITUDE, k-anonymity par défaut en prod** — RÉF =
  `core/kanon/README.md`. Essentiel : indexe full-URL/host+path ET host nu (entrée feed
  host-level ⇒ tout le site ; path-level ⇒ cette page seule — compromis sites légit piratés) ;
  `EngineDeps.kanon` prioritaire sur le Bloom dans `buildEngines` ; 0 FP visé (confirmation
  exacte locale sur `kanon.bin` — un FP blocklist est silençable depuis 2026-07-05 mais reste
  coûteux, l'exactitude prime) ; Bloom (~0,1-0,2 % FP) = banc/dev seulement. L'ÉVAL reste
  Bloom par défaut (comparabilité), `KANON=1` pour basculer ; warning-preview reflète la prod.
- **Allowlist utilisateur = bypass ASYMÉTRIQUE à DEUX niveaux** (par eTLD+1, 100 % local).
  Niveau ORDINAIRE (`has`) : court-circuite les moteurs de SUSPICION
  (`bypassableByAllowlist=true` : lookalike, ml, cert) mais JAMAIS les moteurs de CERTITUDE
  (blocklist/kanon, `=false`) → match blocklist malgré l'allowlist ordinaire = `block` +
  `verdict.userAllowlisted=true` (l'UI explique + propose l'override). Niveau OVERRIDE
  (`hasBlocklistOverride`, force-trust derrière confirmation renforcée — double case à cocher
  dans l'interstitiel → `phishguard:allowlist-override-add`) : silence AUSSI la certitude →
  l'orchestrateur retire les moteurs non-bypassables. L'utilisateur tait une DEVINETTE d'un
  clic, un FAIT avéré seulement via la friction renforcée. L'override implique l'ordinaire
  (`has` = union). Injectée dans `evaluateUrl` (4ᵉ arg optionnel) : non fournie en éval/tests
  → flux identique, chiffres inchangés.
- **`subdomain_brand` = matrice deux axes** (2026-07) : block (0.9×0.85) exige registrable
  INCONNU **et** indice de tromperie (sibling suspect ou pseudo-TLD après la marque,
  `PSEUDO_TLDS` élargie ccTLD/gTLD — mesurée +33 % de blocks nets) ; populaire sans indice →
  silence (info 0.15×0.5, apple.stackexchange.com) ; entre les deux → caution 0.6×0.8 = 0.48,
  corroborable en block par le ML (noisy-OR). « Populaire » = `EngineDeps.popularDomains` =
  Tranco top-100k **moins les suffixes PSL privés** (webflow.io & co louent leurs
  sous-domaines) **moins les hébergeurs abusés** (purge P3, bullet suivant) — via
  `loadPopularDomains`, MÊME filtre au banc et en prod (build-ext).
- **Voie rapide « domaine familier » = P3** (2026-07-05) : registrable ∈ `popularDomains`
  (ou allowlisté) → `evaluateUrl` (5ᵉ arg optionnel) saute les moteurs de SUSPICION ;
  blocklist/kanon tournent TOUJOURS (même asymétrie que l'allowlist) ; aucun marqueur sur le
  verdict. Branché partout : contrôleur, `run-eval`/`eval-system` (le banc reflète la prod),
  warning-preview, build-ext. **La popularité seule était naïve : −16 pts de rappel** (~19 %
  du corpus phishing vit sur des registrables populaires, 85 % sur ~une dizaine d'hébergeurs
  hors PSL privé, UN seul = 60 % de la perte) → **purge des hébergeurs abusés** dans
  `loadPopularDomains` (2ᵉ arg = feed phishing ; ≥ `ABUSE_MIN_HOSTS`=10 hosts dans le feed →
  purgé ; en dessous = abus sporadique, travail de la blocklist full-URL). Discipline du feed
  = celle de la blocklist : éval sur `phishing.train.txt` seul, prod (build-ext,
  warning-preview) sur `phishing.txt` complet. Bilan net : rappel ~45 % (−1 pt),
  **FP légitimes ÷2** (FPR ~0,35 %), latence ressentie disparue.
- **Cert** : Firefox lit le cert en local (zéro fuite) via `getSecurityInfo` dans le listener
  bloquant — cache rempli AVANT `evaluateUrl`, faits dispo pour la navigation courante.
  Chrome : **AUCUN cert source** (`NullCertSource`) — le chemin CT logs (crt.sh) serait une
  requête externe, exclu par « zéro requête externe » ; `ct-source.ts` reste un parseur testé
  si la décision est un jour revue (et resterait gated). Firefox plus capable que Chrome.
- **Extension = contrôleur partagé** — RÉF = `platform/README.md` (contrat de messages, états,
  fail-open, back-suppression, pièges esbuild, recettes). Essentiel : `BackgroundController`
  testé, entrées minces (Chrome `onCommitted`+`tabs.update` = flash bref, plafond MV3 ;
  Firefox `onHeadersReceived` bloquant = zéro flash) ; ML embarqué = **CnnModel pur-TS**
  (~17 ms/URL suffit ; onnxruntime-web = optimisation future) ; blocklist = `kanon.bin` LOCAL ;
  **fail-open** (init cassée ⇒ navigation jamais bloquée) ; état mémoire du contrôleur =
  perdable sans danger (durable ⇒ storage, pattern allowlist).
- **Signaux hors-URL = "zéro requête externe, JAMAIS"** (choix tranché) : seulement cert local
  (Firefox), schéma HTTP/HTTPS, et bases locales. **WHOIS hors périmètre** (fuite). Pas de
  modèle de réputation entraîné (données périssables : un phishing meurt en heures/jours).
  Tout signal cert reste **corroboratif/gated, jamais bloquant seul** (Let's Encrypt rend
  "cert récent / HTTPS valide" faible : tout site neuf légitime en a un).
- **Entrée ML = host seul** (2026-07-04, `mlInputUrl` dans `ml-lookalike.ts`) : le corpus
  d'entraînement est du `https://<hostname>` nu → passer `rawUrl` complet au CNN était
  HORS-DISTRIBUTION : sorties saturées p≈1 sur des légitimes à cause du seul chemin/query
  (`account.proton.me/authorize?…` → block). Découvert au premier usage réel, INVISIBLE au
  banc (éval hostname-only — même classe de bug que le biais www./sous-domaines). Le
  classifieur reçoit `https://` + hostname, exactement la forme d'entraînement (test
  d'invariant dans `test/ml.test.ts`) ; la blocklist, elle, indexe toujours l'URL complète.
  Si le corpus inclut un jour des chemins, changer `mlInputUrl` dans le MÊME commit que le
  réentraînement.
- **CNN URL = 2ᵉ moteur ML, corroboratif, JAMAIS rouge seul** (entraîné 2026-07-11→12,
  câblé 2026-07-12) : `core/engines/ml-url.ts` (`kind: ml.url`, artefacts `cnn_url_*`,
  méta PROPRE : seuil 0,9763, `thresholds{high 0,824, medium/low 0,976}`, percentiles P4,
  `max_url_len` 256 — lue par CnnModel, jamais en dur). Sévérité [0,4-0,9] × **weight
  0,8** → contribution max 0,72 < block 0,75 dans TOUS les modes : seul ⇒ bannière au
  mieux (et silencieux sous p≈0,98) ; le rouge exige une corroboration (noisy-OR avec
  déterministe/CNN domaines/blocklist). **Contrat d'entrée** (P1 s'applique PAR modèle,
  MESURÉ par le garde-fou A/B de run-url-train.sh) : l'URL de navigation TELLE QUELLE +
  garde de forme `mlUrlInput` (http(s) avec chemin non trivial ou query, sinon MUET) —
  jamais un host nu reconstruit (forme sans slash = artefact de feed, p≈1 sur 99,3 % des
  hôtes légitimes) ; racine = angle mort ASSUMÉ (le CNN domaines + la blocklist couvrent).
  Mêmes 19 features/extracteur (assets partagés), known-legit court-circuité, P3/
  allowlist/porte privacy identiques au ML domaines. **Banc URL** (10k, discipline
  train) : rappel système 21,2 % → **61,5 %** (+40 pts ; 953/2365 positifs invisibles à
  TOUS les autres moteurs = la couverture « sites compromis » visée), **FP block 13 → 13
  (aucun rouge ajouté, contrat vérifié)**, FP caution 49 → 60, FP propres 12 (0,2 %,
  moins que le CNN domaines) ; banc hostname **bit-identique** (garde de forme ⇒ muet
  sur `https://host`). Banc URL = `DATASET=train/data/url/dataset.test.jsonl
  EVAL_LIMIT=… eval:system` (`ML_URL=0` = AVANT/APRÈS).
- **Leurres d'URL = moteur déterministe structurel** (2026-07-13, suggestion #3) :
  `core/engines/url-lure.ts`, règles EXPLICABLES sur la STRUCTURE de l'adresse (le
  vocabulaire reste au ML), reasons UI dédiées (`lure.*` dans `reasonText` + i18n).
  Barème (sév×poids ; caution 0.4 / block 0.75 / gate 0.35) : userinfo `@` en forme de
  domaine (suffixe ICANN réel — `paypal.com@evil.tld`) 0.765 = SEUL cas block seul
  (tromperie délibérée, zéro usage légitime) ; IP obfusquée (hex/octal/entier, détectée
  en comparant le texte brut à la normalisation WHATWG) 0.7225 ; IP publique nue 0.48 ;
  redirection embarquée vers marque `brands.legit` 0.48 ; userinfo simple 0.44 ;
  redirection générique (query → URL absolue vers un AUTRE registrable) 0.36 = ouvre la
  porte privacy, jamais seul ; port exotique 0.28 = corroboratif pur. GARDES anti-FP :
  IP privée/loopback/CGNAT = silence ; userinfo simple et port silencieux sur hôte
  local (`localhost`, sans point, `.local/.internal/.lan/.home`, IP privée) — routeurs,
  NAS, dev ; même registrable exclu du redirect ; court-circuit known-legit ; UN seul
  signal émis (le plus fort — indices corrélés, pas de cumul noisy-OR). Suspicion
  (bypassable, sauté par P3), pas de `setSeverity` (grammaire déterministe fixe).
  `LURE=0` au banc = AVANT/APRÈS.
- **Signaux DOM corroboratifs = la page corrobore l'adresse APRÈS coup** (2026-07-13,
  suggestion #1) : deux faits structurels relevés par `ui/banner.js` UNIQUEMENT quand le
  background le demande (`TabState.wantDomFacts` : verdict déjà ≥ porte privacy 0.35, non
  bloqué, non allowlisté — la navigation ordinaire n'est JAMAIS sondée) → message
  `phishguard:dom-facts` → interprétation 100 % TS (`core/engines/dom-signals.ts`, pur,
  testé) → `corroborate()` (score.ts, noisy-OR monotone : un verdict ne peut que MONTER)
  → badge rafraîchi + `tabs.update` vers l'interstitiel si franchissement block (les DEUX
  plateformes — la page est déjà chargée, pas de redirect bloquant possible). Barème :
  formulaire mot de passe postant vers un AUTRE registrable 0.7×0.8 = 0.56 ; marque
  (brands.ts) dans le `<title>` (match au mot entier sur titre FOLDÉ — attrape PayPa1,
  et les marques multi-mots car le titre garde ses espaces) 0.5×0.8 = 0.40 ; les deux
  émis (faits indépendants, contrairement à url-lure) mais 0.736 < 0.75 = JAMAIS rouges
  seuls ; promotions réelles : caution 0.48 + formulaire → 0.771 block, porte 0.36 +
  titre → 0.616 caution. GARDES : registrable known-legit muet ; action vers le même
  registrable ou vers un domaine known-legit (un kit poste vers SON collecteur, pas vers
  la marque) ignorée ; `getAttribute("action")` contre le DOM clobbering ;
  `sanitizeDomFacts` borne le payload ; message idempotent (filtre sur l'engine
  `dom-signals`), périmé (URL ≠ verdict)/en pause/non sollicité ignoré. PAS un Engine de
  buildEngines (à la navigation le DOM n'existe pas — verdict d'abord, faits ensuite) :
  banc offline INTACT par construction (aucun DOM au corpus), validation en usage réel
  comme le cert. Sondage UNE fois à document_idle, main frame seulement (kit à rendu
  tardif ou en iframe = angle mort assumé ; la suggestion #2 « focus mot de passe » en
  serait la suite événementielle). RÉF détaillée = `platform/README.md` (« Post-load
  DOM corroboration » + table des messages).
- **P4 — jamais la proba brute dans l'UI** (2026-07-05) : au-delà du seuil la sigmoïde SATURE
  par construction (rouge « ML seul » ⇒ p ≥ 0,999 ; la confiance du modèle ne mesure pas sa
  justesse). Le detail ML affiche le percentile du LOGIT parmi les phishing du banc :
  « Ressemblance avec les hameçonnages connus : nette/forte/très forte (plus marquée que N %
  des cas recensés) » (< 70 / 70-90 / > 90 ; seuil ≈ P53 → plage réelle ~54-99). Mécanique :
  `Classifier.predictRaw?()` optionnel (CnnModel/TreeModel ; backend ONNX sans → phrase sans
  chiffre, une seule inférence) ; `logit_percentiles` P1..P99 écrits par evaluate.py dans les
  métas (MÊME cycle de vie que le seuil — jamais en dur ; logit CNN = sortie pré-sigmoïde du
  graphe ONNX déployé, la sigmoïde float32 sature dès logit ≈ 16,6). p/logit/percentile →
  `signal.debug` (jamais rendu par l'UI, imprimé par ui:warning-preview).
- **Sévérité utilisateur = réglage « Protection », NE déplace QUE le seuil ML** (décidé
  ensemble 2026-07-08). Trois modes = storage `phishguard.severity` low/medium/high, labels UI
  **Réduite/Modérée/Renforcée** (catégorie renommée « Sévérité »→« Protection », valeurs storage
  inchangées). Points de fonctionnement ML calculés et ÉCRITS par `evaluate.py` dans les métas
  (`thresholds{low,medium,high}`, MÊME cycle de vie que `threshold`, jamais en dur ; cible
  inatteignable ⇒ mode omis ⇒ repli `threshold`) : **high** = précision ≥ 0,97, seuil ~0,942
  (ML seul au full test : rappel 60,3 %/FPR 1,86 % vs 46,3 %/0,47 % en medium) ; **medium** =
  le seuil de déploiement (précision ≥ 0,99, défaut calibré — identique à avant par
  construction, = AUCUN appel setSeverity) ; **low = MÊME seuil que medium, le cap P2 définit
  le mode à lui seul** (sévérité ML plafonnée 0,8 → 0,68 < block 0,75 : le ML SEUL ⇒ caution
  max, le rouge exige déterministe/blocklist/corroboration). **Low RÉVISÉ le jour même**
  (retoqué par l'utilisateur, à raison) : la v1 montait aussi le seuil à précision ≥ 0,995 —
  −7 pts de rappel pour ~0,15 pt de FPR. En zone saturée l'échange seuil↔FP vaut **~32 vrais
  positifs sacrifiés par FP évité** (vs 10:1 sur le segment high→medium), et les FP qui font
  mal (~42 « rouges » ML-seul saturés, sur 374 FP ML) SURVIVENT à la hausse de seuil — seul le
  cap les neutralise. Sens du mode : « jamais bloqué sur le seul avis du modèle », PAS « moins
  d'alertes » (même couverture que medium ; l'interstitiel FP devient bannière discrète).
  NE BOUGENT JAMAIS : blocklist/kanon (certitude), porte privacy, P3,
  `subdomain_brand`, seuils caution/block de `score.ts` (la « grammaire » des verdicts).
  Câblage : le popup écrit le storage, le background OBSERVE (`platform/shared/severity.ts`,
  init + onChanged) → `controller.setSeverity()` → `Engine.setSeverity?` (ml seul).
  Banc système (EVAL_LIMIT=20k, discipline train ; ventilation « niveaux » d'eval-system =
  bannière vs interstitiel, ajoutée pour rendre le cap mesurable) : medium 30,6 %/0,3 %
  (phishing bloqués 15,7 %, FP block 5 / caution 27) ; low IDENTIQUE en flagged — vérifié
  bit-à-bit TP 3064/FP 32 — mais phishing bloqués 2,5 % (le reste en bannière) et FP block
  5 → 3 (les 2 rouges ML-seul du sous-échantillon neutralisés, restent les déterministes) ;
  high 43,2 %/1,1 % (bloqués 23,3 %, FP block 12 / caution 94) ; FP déterministes constants (7)
  et blocklist 0 dans les trois modes. **Piège de lecture du banc** (compris au passage) : la purge P3 du banc utilise
  `phishing.train.txt` et le split groupé envoie des hébergeurs ENTIERS au test
  (weeblysite.com : 0 host train / 9 432 au feed complet) → le banc mesure le démarrage à
  froid, P3 y dédouane ~19,5 % du phishing test ; la PROD purge sur le feed complet. Comparer
  des modes = même discipline ; comparer au chiffre « prod » (~45 %) = `PHISH_FEED=phishing.txt`
  (vérifié 2026-07-08 : medium y redonne 45,8 %/0,3 % — aucune régression, juste deux disciplines).

## Invariants (règles dures)
- Réponds en français. `python3`, jamais `python`. `npm run check` doit passer avant de conclure.
- Ne JAMAIS réintroduire de skew train/serve (features en TS uniquement ; encodage CNN défini
  une fois ; entrée ML = host seul via `mlInputUrl`, la forme exacte du corpus).
- Ne pas faire fuiter de données sur les sites légitimes.
- **Allowlist = DEUX niveaux** (cf. Décisions) : l'ordinaire ne silence que la suspicion, seul
  l'override renforcé silence la blocklist. Ne jamais rendre `has()` asynchrone ; ne jamais
  injecter l'allowlist dans `eval/` (`hasBlocklistOverride` absent = override no-op → chiffres
  identiques).
- **`isKnownLegitDomain` > blocklist — NON NÉGOCIABLE** (décision utilisateur 2026-07-05) :
  un domaine dont le registrable est dans `brands.legit` ne peut JAMAIS être bloqué par la
  blocklist. Application : rejet au BUILD (`tools/feed-vetting.ts`, partagé build-kanon ET
  build-blocklist, entrées rejetées loguées) ET court-circuit au RUNTIME dans les deux moteurs
  blocklist — ceinture-bretelles qui protège aussi un artefact déjà empoisonné. Le vetting se
  fait sur NOTRE liste curatée, jamais sur Tranco (gamable, contient du phishing).
- **Ajouter une feature = l'ajouter à `FEATURE_NAMES` (ordre figé) ET réentraîner** (sinon
  désalignement). Garder les features faibles-mais-positives (ne retirer que si elles nuisent).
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
- Builders sur feed réel : jamais de `push(...spread)` / `Math.max(...spread)` (déborde la
  pile) — boucle `for..of`.

## Résultats réels (corpus 2026-07 : 391k phishing, source Phishing.Database
(https://github.com/Phishing-Database/Phishing.Database) ; légit = Umbrella top-1M
vetté Tranco + union Tranco en www. — 698k hostnames, 54-76 % AVEC sous-domaine ; test disjoint)
- **HISTOIRE CRITIQUE (ne pas re-tomber dedans)** : l'ancien corpus légit (Tranco = registrables
  NUS, 0 % de sous-domaines vs 68 % côté phishing) faisait apprendre "sous-domaine ⇒ phishing" :
  un simple `www.` poussait le FPR légitime à ~100 % (delta proba médian +0,84) — extension
  inutilisable en usage réel, invisible au banc (même distribution train/test). Les anciens
  chiffres (AUC 0.936/0.964, rappels 0.765/0.814, "subdomain_depth domine 10×") étaient CET
  artefact. Le strip `www` dans normalize.ts a été testé puis ANNULÉ : correction par les
  DONNÉES (corpus Umbrella), pas par le code — le garde-fou A/B `www.` (cf. Décisions) verrouille.
- **LightGBM** (19 features) : AUC **0.720** ; à precision 0.99 → seuil ~0.944, rappel **0.047**.
  Sur distribution réaliste les features agrégées ne séparent plus (les hostnames légit réels —
  CDN, télémétrie — ont la même FORME que le phishing). **Ne porte plus rien** (rappel système
  5,8 %) : rétrogradé **fallback opt-in** — le CNN est le défaut partout.
- **CNN hybride** (~47,5k params, ONNX 188 Ko, **EPOCHS=12** — plateau val_AUC à ~11) :
  AUC **0.919** ; à precision 0.99 → seuil ~0.991, rappel **0.463**. **Seul backend ML viable**
  (il lit les caractères, signal lexical réel).
- **Système combiné** (eval:system) : LightGBM 0.923 / 0.058 ; CNN **0.982 / 0.467**, FPR 0.9 %
  (après P3 : rappel ~45 %, FPR ~0,35 %). Déterministe ~3,5 %, blocklist ~0 sur test disjoint
  (normal, sa valeur = fraîcheur en prod).
- **Plafond URL honnête** : CNN ~0.92 d'AUC / ~47 % de rappel système à haute précision, quel que
  soit le corpus honnête. Le gain « époques » est épuisé ; ne pas grossir le modèle (47,5k params
  = la bonne taille extension). Leviers restants : blocklist fraîche en prod, cert local,
  correctifs FP — pas une feature de plus.
- **FP subdomain_brand corrigés** (2026-07) : FP block ~106 → **7** sur 80k légitimes (le
  reliquat = infra DNS jamais naviguée, akadns.net/fastly-edge) ; système CNN inchangé.
  Coût : 249 phishing dédouanés (hébergeurs populaires hors PSL sans indice).
  **Reliquat FP block = ~90 typosquats** pré-existants : domaines réels de marques hors
  `brands.legit` (googlemail.com, microsoftonline.cn, office365.cn, accounts.google.de…),
  cross-marque stream≈steam, optum≈optus, correios≈correos, et fold `3→e` agressif
  (app3→appe≈apple) — cf. tâche 4.
- Résiduel ML assumé : un token aléatoire sur hébergeur mutualisé (`osv5m.github.io` & co)
  peut sortir ROUGE via le ML seul (P2 écarté) — allowlistable, interstitiel honnête (P4),
  pas mieux sans nouveau corpus.

## Tâches à venir
0. **Validation navigateur = FAITE, en continu** (confirmé par l'utilisateur 2026-07-13) :
   il teste en temps réel dans le navigateur au fil de chaque chantier — ne PAS reprogrammer
   de « session de validation » groupée, ne pas traiter les chantiers récents (kanon.bin,
   override allowlist, CNN URL, signaux DOM, url-lure, pause, check-url, import/export,
   sévérité, langue) comme du code jamais exercé. Reliquat éventuel : `npm run kanon:audit`
   sur l'artefact COURANT (revue humaine des candidats, `--purge` gated).
1. **Strate 1 — enrichir le moteur cert (Firefox)** : âge du cert + émetteur/auto-signé, règles
   DÉTERMINISTES, signal **corroboratif/gated jamais bloquant seul**, zéro requête. Test crucial :
   cert récent Let's Encrypt sur site banal → ne bloque RIEN. (Non mesurable en offline : le cert
   se lit en direct sur site vivant → validation par usage réel.)
2. **Calibration en usage réel ~1 semaine** (reliquat Phase 5) : seuils `caution`/ML selon
   ressenti, décider ce qui mérite du polish UI en Phase 6 (logo/couleurs/copy finaux,
   centraliser la palette dupliquée popup.js/surface.ts — cf. `ui/README.md`).
3. **Phase 6 — distribution : RÉF = `store/README.md`** (paquet, zip des sources, textes des
   fiches fr/en, single purpose, justifications de permissions, notes aux relecteurs,
   captures, checklist). Politique publique = `PRIVACY.md` (fr+en). Licence = `LICENSE`
   (**GPL-3.0-or-later**, texte FSF ; copyright « Savvy Fish <notphished@protonmail.com> » ;
   `package.json` porte `license`+`author`). Décisions figées 2026-07-13 :
   - **Identité IRRÉVERSIBLE** : id gecko `{04ac9e5e-ba31-406f-80b7-8de7e3851053}` (UUID, PAS
     la forme e-mail — le mail reste le compte dev). Le changer = nouvelle extension, les
     installés ne reçoivent plus de MAJ. **Versions : 0.9.x en privé, 1.0.0 RÉSERVÉE au
     lancement** (un numéro envoyé à AMO est brûlé à vie, canal unlisted compris).
   - **Paquet = `dist/<browser>/` SEUL, ~3,9 Mo zippé** (50× sous la limite AMO de 200 Mo) :
     `train/data` est une entrée de BUILD (tranco+phishing → `popular-domains.json` ; feeds →
     `kanon.bin`), aucun feed brut embarqué. Zipper depuis l'INTÉRIEUR du dossier.
   - **Fraîcheur blocklist v1 = la liste voyage DANS l'extension** (mise à jour par le store,
     auto chez l'utilisateur en ~24 h). Le téléchargement séparé d'un `kanon.bin` statique est
     ÉCARTÉ pour la v1 : coût réseau marginal NUL par le store (le navigateur interroge déjà
     Mozilla/Google chaque jour) vs un hôte de plus qui voit IP+cadence ⇒ la voie store est la
     MEILLEURE des deux côté privacy, et préserve la phrase forte « aucune requête ». Prix =
     latence (cadence + file de relecture) ⇒ publier toutes les 1-2 semaines. Rouvrir SEULEMENT
     si l'usage réel montre du phishing frais raté qu'un bin quotidien aurait attrapé.
   - **Argument de revue (vérifié) : le bundle livré ne contient AUCUN endpoint réseau.**
     esbuild tree-shake `HttpConfirmer` (kanon distant) et `ct-source` (crt.sh) — absents de
     `background.js` ; les seuls `fetch()` visent `runtime.getURL(...)` (fichiers embarqués).
     Preuve en une commande : `grep -E "https?://" dist/firefox/background.js` (ne sort que des
     regex de schéma + le filtre webRequest). Ne pas casser ça : tout import qui rendrait ces
     modules atteignables réintroduirait une adresse de serveur dans le paquet.
   - **Durcissement pré-store FAIT** (2026-07-13, détail = `platform/README.md`) :
     `isNavigableUrl()` filtre `http(s):` sur les URLs des messages `proceed`/`allowlist-add`/
     `allowlist-override-add` avant `tabs.update` (13 tests, « navigation guard ») ;
     `warning.html` retiré des `web_accessible_resources` de CHROME (Firefox en a besoin pour
     son `redirectUrl`, pas Chrome qui passe par `tabs.update`). ⚠️ **Ce dernier point n'est PAS
     vérifié en vrai Chrome** (harnais headless incapable de piloter les onglets, témoin positif
     en échec) : au prochain test Chrome, bloquer un site → l'interstitiel doit s'afficher ; page
     blanche ⇒ remettre `ui/warning.html`+`ui/warning.js` dans le manifest Chrome.
   **Restant** : (a) héberger `PRIVACY.md` et remplacer les `<URL>` des fiches ; (b) captures
   1280×800 ; (c) compte CWS (5 $). Le zip des SOURCES est déjà reproductible tel quel (vérifié
   2026-07-13 : modèles CNN + CNN URL, `blocklist-feed.alive.txt`, phishing.txt et tranco.txt
   sont TOUS versionnés — ne pas les croire manquants). **Dépôt public GitHub (2026-07-17)** :
   `train/data/` est privé (gros corpus dérivés, ~1,7 Go) SAUF les 4 entrées ci-dessus
   (`tranco.txt`, `phishing.txt`, `blocklist-feed.alive.txt`, `feeds-extra/`) qui restent
   versionnées — la reproductibilité du build depuis le dépôt seul est préservée ; seuls les
   corpus d'entraînement bruts (ré-générables depuis Phishing.Database + Umbrella, cf.
   `train/README.md`) ne sont plus dans l'historique public. `.venv/` et les artefacts `aider`
   purgés de l'historique (bloat, aucun secret trouvé à l'audit).
4. **Correctifs FP typosquat (~90 FP block au banc)** : compléter `brands.legit` avec les
   domaines réels des marques (googlemail.com, google ccTLD, microsoftonline.cn,
   office365.cn…) — le plus rentable, sert DEUX usages (typosquats + vetting blocklist) ;
   réfléchir aux cross-marques à distance 1 (stream≈steam, optum≈optus, correios≈correos :
   vraies entreprises distinctes) et au fold `3→e` (app3→appe≈apple). Au passage : marques
   multi-mots inertes (`tokenize()` coupe sur `[-_.]` → "bank of america" ne matche jamais) —
   ajouter les formes collées/acronymes comme keywords (`wellsfargo`, `bofa`, `amex`,
   `office365`).
5. **Réouvertures conditionnelles** (retours du premier usage réel, tout le reste est fait) :
   **P2** (cap « ML seul » → caution) ÉCARTÉ 2026-07-05 (FP quasi absents en usage réel,
   ~0,3 % au banc après P3) — ne rouvrir que si le ressenti FP revient ; mécanique prête :
   cap severity ~0.8 → sev×weight < 0.75 (rouge = déterministe/blocklist/ML corroboré),
   chiffrer AVANT/APRÈS via eval:system. **P5** (perf) rétrogradé — ne rouvrir que si la
   latence ressentie revient ; mécanique : timing par navigation derrière `PHISHGUARD_DEBUG`,
   mémo verdict par host (moteurs host-level seulement — kanon reste par URL), parse CNN différé.
6. (Optionnel) Réactiver `separator-swap` si corpus dédié dispo. Règle prête : préfixe avant le
   1er tiret ∈ `SUBDOMAIN_PREFIXES`, domaine swappé ∈ `legit.txt` complet, original non légitime.
   Désactivé car rappel 0 % sur le corpus (cible = universités/hôpitaux, absents du corpus).
7. **Réglages — suite** (la sous-vue Paramètres du popup EXISTE, cf. Fait ; **thème** FAIT et
   validé Firefox 2026-07-07 ; **sévérité/Protection** CÂBLÉE 2026-07-08, cf. Décisions
   « Sévérité utilisateur » — validation navigateur restante, avec la tâche 0).
   Restant : **langue** — FAIT côté code 2026-07-09 (cf. Fait « L10n EN ») ; validation
   navigateur restante, avec la tâche 0 ;
   **dark mode AUTO en popup réel** — reste CLAIR
   sur bureau sombre (constat 2026-07-07 : les pages moz-extension dérivent
   `prefers-color-scheme` du thème NAVIGATEUR, pas de l'OS ; le standalone file:// suit
   l'apparence « sites web » et marche → l'aperçu ne reproduit PAS le bug). EN ATTENDANT :
   bouton Auto RETIRÉ sur Firefox uniquement (2026-07-07, `noAutoTheme` dans popup.js —
   détection = global `browser`, sélecteur 2 positions, « auto » stocké affiché Jour SANS
   réécrire le storage ; aperçu de la variante : `popup.html?browser=firefox`). Piste de
   vrai fix (→ restaurer Auto) : relayer `matchMedia("(prefers-color-scheme: dark)")`
   depuis un content script (banner.js tourne déjà sur chaque page, contexte qui voit le
   BON signal) → storage → `applyTheme()` en mode Auto ; page options dédiée seulement si
   la sous-vue déborde.
   Détail UI = `ui/README.md` (« Settings sub-view ») ; ces réglages = storage direct du
   popup, ne transitent PAS par le background — AUCUN message même pour la sévérité :
   le background OBSERVE `phishguard.severity` (init + `storage.onChanged`,
   `platform/shared/severity.ts`).
8. **CNN URL — reste** (modèle + moteur FAITS, cf. Décisions « CNN URL » et Fait) :
   (a) validation NAVIGATEUR avec la tâche 0 (rebuild ext → URL profonde de kit sur
   domaine inconnu ⇒ bannière/renfort ; homepage ⇒ rien ; badge/interstitiel corroboré) ;
   (b) calibration du poids (0,8) en usage réel ~1 semaine, avec la tâche 2 — si le
   ressenti FP bannière revient, baisser le weight (mécanique = Décisions) ; (c) le
   garde-fou A/B tourne à CHAQUE réentraînement (étape 6/6 de run-url-train.sh, gated).

## Fait (ne pas refaire)
- **Signaux DOM corroboratifs ✅ CODE** (2026-07-13, suggestion #1 — contrat/barème/gardes
  = Décisions « Signaux DOM corroboratifs ») : `core/engines/dom-signals.ts`
  (scoreDomSignals + sanitizeDomFacts) + `corroborate()` (score.ts) + `wantDomFacts`/
  message `phishguard:dom-facts` (contrôleur) + sonde `collectDomFacts` dans
  `ui/banner.js` (la SEULE lecture de contenu de page de toute l'extension, sur demande
  uniquement — en-têtes privacy de banner.js et des README réécrits en conséquence) ;
  reasons `dom.*` (warning.ts) + i18n EN (2 headlines + 2 motifs). Tests :
  `test/dom-signals.test.ts` (17) + 7 tests contrôleur (promotion caution→block avec
  interstitiel, ok→caution, idempotence, périmé/malformé, allowlist tardive, pause) +
  i18n/warning verrouillés. Collecte validée en headless Chrome sur le VRAI banner.js
  (action étrangère + relative résolue collectées ; clobbering/sans-action/sans-mdp/
  javascript: exclus ; type="PASSWORD" attrapé). Banc offline intact par construction.
  Validation navigateur = tâche 0 (page suspecte avec formulaire exfiltrant ⇒ promotion
  visible ; page saine ⇒ aucun sondage, vérifiable au débogueur réseau/console).
- **Pause temporaire ✅ CODE** (2026-07-13, suggestion #7) : bouton unique en bas du
  popup — suspend TOUTE la protection, **blocklist comprise** (la pause remplace la
  désinstallation ; pas d'asymétrie façon allowlist, elle est bornée dans le temps à
  la place) pendant **`PAUSE_DURATION_MS` = 1 h** (24 h → 30 min le 2026-07-13,
  → 1 h le 2026-07-14 ; constante dans `platform/shared/pause.ts`, UNE source — décision produit
  changeable là, PAS un réglage ni un flag ; le popup formate la durée — min ou h —
  depuis `durationMs` de la réponse, jamais en dur ; échéance affichée heure seule le
  jour même, date ajoutée passé minuit). Échéance dans storage.local (`phishguard.pauseUntil`, pattern
  allowlist : miroir mémoire + onChanged, survit au worker MV3) ; reprise AUTO à
  l'échéance (testée à chaque navigation, aucun timer) ou anticipée (même bouton).
  Messages `phishguard:pause{,-clear,-state}` (contrat = `platform/README.md`) ;
  badge nettoyé pendant la pause (« rien vérifié » ≠ « rien trouvé ») ; `check-url`
  reste actif (démarche explicite). Copy fr/en i18n.js (`pause*`), aperçu standalone
  `?paused=1`. Tests : `test/pause.test.ts` + contrôleur. Éval intacte (contrôleur
  hors banc). Validation navigateur = avec la tâche 0.
- **Moteur « leurres d'URL » ✅ CODE** (2026-07-13, suggestion #3 — barème/gardes =
  Décisions « Leurres d'URL ») : `core/engines/url-lure.ts` + buildEngines (prod/banc/
  preview), reasons `lure.*` (warning.ts) + i18n EN (4 headlines, 3 details statiques,
  3 motifs), compteurs + `LURE=0` dans eval-system, `test/url-lure.test.ts` (16 tests).
  AVANT/APRÈS (AVANT = référence reproduite bit-à-bit) : banc hostname 20k — FP
  IDENTIQUES (32 ; block 5/caution 27), url-lure seul 1,3 % (hôtes IP du feed),
  rappel 30,6 % (+1 TP), **+43 phishing promus bannière→interstitiel** (block 15,7 →
  16,1 %) par corroboration ; banc URL 10k — FP IDENTIQUES (73 ; block 13/caution 60),
  **0 FP url-lure sur 7 635 URLs légitimes CC**, rappel 61,5 % inchangé, +3 blocks
  (415→418). Sa valeur réelle = reasons lisibles + promotion caution→block + règles
  indépendantes de la fraîcheur (le banc offline sous-estime : userinfo/@ et IP
  obfusquées sont rares dans les feeds morts-vivants). Validation navigateur = tâche 0.
- **Phases 0-5 ✅** : moteurs lookalike / blocklist (Bloom puis kanon) / cert gated / ML
  (LightGBM Phase 4, CNN hybride Phase 4b, feature `risky_tld`) ; allowlist 2 niveaux ;
  interstitiel + bannière caution + popup + badge ; extension branchée (contrôleur partagé,
  validée manuellement sur Firefox : block, caution via `serve:caution`, corroboration cert
  réelle observée — cert auto-signé ⇒ block).
- **Corpus réaliste ✅** (2026-07) : biais sous-domaines diagnostiqué (A/B `www.`) → migration
  Umbrella + union Tranco-www + réentraînement. Strip `www` testé puis ANNULÉ (correction par
  les données, pas par le code).
- **CNN défaut partout ✅** ; `EPOCHS=12` ✅ (plateau — ne pas pousser plus loin) ; LightGBM
  rétrogradé fallback opt-in ✅ ; seuil auto-recalé par `evaluate.py` ✅ ; analyse d'erreurs ✅.
- **separator-swap codé puis DÉSACTIVÉ ✅** (rappel 0 % sur le corpus — règle prête, tâche 6).
- **Correctifs FP subdomain_brand ✅** (2026-07) : matrice populaire×indice + `PSEUDO_TLDS`
  élargie (A/B validé) + `popularDomains` filtré — FP block ~106→7, système inchangé.
- **k-anonymity défaut prod ✅ + format binaire `kanon.bin` ✅** (2026-07-05 : 12,3 Mo JSON →
  1,06 Mo ; banc KANON=1 identique bit-à-bit ; l'extension n'embarque QUE le bin).
- **Blocklist RECONSTRUITE ✅** (2026-07-05) : l'artefact déployé était le `.csv` SEUL →
  reconstruit depuis l'union alive-checkée (`tools/alive-check.ts` neuf, DoH Cloudflare,
  ~1000 hôtes/s ; 669k → 372k clés, `kanon.bin` 2,9 Mo ; vetting a rejeté 13 poisons au
  build dont www.google.com). Vérifié au banc ; navigateur = tâche 0.
- **`compromised_url.csv` RETIRÉ de la source blocklist ✅** (2026-07-09) : feed « Current
  compromised URLs » de qualité médiocre (citait des sites légitimes — Dropbox, Google
  Drive… — que le vetting `brands.legit` ne couvre que partiellement). Source réduite à
  `phishing.txt` + `feeds-extra/` (retiré de `alive-check.ts` ET `dump-phishing-registrables.ts`,
  fichier supprimé). Régénéré SANS re-résoudre 392 k hôtes : cache semé depuis le feed alive
  existant (union restreinte à phishing.txt = reconstruction exacte de sa contribution, zéro
  réseau) puis run incrémental pour les 247 hôtes neufs de `feed.txt`. Piège rencontré :
  `CONCURRENCY=500` sur un cache VIDE fait throttler Cloudflare (déluge d'« uncertain ») +
  OOM sur 392 k hôtes → sur un run à froid, concurrence basse. union ~392 k → alive ~232 k →
  `kanon.bin` **~1,8 Mo** (7 poisons rejetés au vetting). `npm run check` vert (FP 0).
  Navigateur = tâche 0.
- **Retours premier usage réel ✅** : P1 entrée ML host-only (FP proton corrigés, banc inchangé
  par construction) ; P3 voie rapide + purge hébergeurs abusés (naïf = −16 pts de rappel, un
  hébergeur = 60 % ; après purge rappel ~45 %, FP ÷2, latence ressentie disparue) ; P4
  percentile logit (banc strictement inchangé, validé sur aperçu réel). **P2 ÉCARTÉ**, **P5
  rétrogradé** (tâche 5).
- **Fin de l'in-silençable + `isKnownLegitDomain` > blocklist ✅ CODE** (2026-07-05, tâche 9
  historique) : allowlist override (2ᵉ clé storage, message `allowlist-override-add`, double
  case interstitiel) + `feed-vetting.ts` (rejet build) + court-circuit runtime (2 moteurs) +
  `kanon-audit` scan/purge gated. Éval inchangée par construction. Navigateur = tâche 0.
- **Bannière : ✕ = affichage courant SEULEMENT**, réapparaît à chaque chargement, silence
  durable = allowlist uniquement (décision utilisateur 2026-07-04 — ne pas réintroduire de
  mémoire de dismissal, cf. `ui/banner.js`).
- **Logo renommé + dark mode popup ✅** (2026-07-06) : assets `ui/assets/png/` renommés
  (`savvy-fish-icon-*`→`icon-*` ; wordmark `-light`/`-dark`, un par thème) — manifests +
  `popup.html` recâblés. Popup thémé par tokens CSS + `data-theme` (auto via
  `prefers-color-scheme`, repli `browser.theme` Firefox, override `?theme=` pour l'aperçu) ;
  fond sombre `#211a3a` = fond incrusté de `wordmark-dark.png`. **Limite Firefox** (Linux/Snap :
  `prefers-color-scheme` reste clair sur bureau sombre ; `browser.theme.getCurrent()` = `{}`
  sur les thèmes intégrés → aucun signal in-page) → **CONTOURNÉE 2026-07-07** par le choix
  explicite Jour/Nuit du popup (bullet suivant), mais **AUTO reste clair en popup réel**
  (les pages moz-extension dérivent la media query du thème NAVIGATEUR ; le standalone
  file:// suit lui l'apparence « sites web » → Auto y marche, aperçu trompeur) — piste de
  vrai fix en tâche 7. Interstitiel/bannière restent monochromes (la couleur EST le
  signal). Détail = `ui/README.md`.
- **Popup : sous-vue Paramètres ✅** (2026-07-07, thème + langue VALIDÉS Firefox) : roue
  dentée en haut à droite (PNG thémés `settings_light/dark.png`, token `--settings-icon`
  même mécanique que le wordmark), bascule locale `#view-main`/`#view-settings` SANS message
  background. Sélecteur de thème 3 positions soleil/Auto/lune (pictos thémés
  `sun/moon_light|dark.png` ; `phishguard.theme` dans storage.local, lu EN PREMIER par
  `applyTheme()` ; Jour/Nuit VALIDÉS en popup réel — AUTO menteur sur Firefox → bouton
  RETIRÉ là-bas (2 positions, `noAutoTheme`), cf. tâche 7 ; Auto = détection d'avant,
  conservé sur Chrome/aperçu) + sélecteur
  de langue Français/English (`phishguard.lang` — CÂBLÉ 2026-07-09, cf. « L10n EN »)
  + sélecteur de PROTECTION (pictos poissons ferrés `{one,two,three}_hook_*` : 3 poissons =
  Réduite, 1 = Renforcée ; `phishguard.severity` low/medium/high — CÂBLÉ, bullet suivant).
  Interrupteurs génériques `.seg`/`.seg-2` + `segSet`/`segInit`. Détail = `ui/README.md`
  (« Settings sub-view »).
- **Sévérité/Protection CÂBLÉE ✅ CODE** (2026-07-08, décision + design = Décisions
  « Sévérité utilisateur » ; low révisé le jour même en « cap seul », cf. Décisions) :
  `evaluate.py` écrit `thresholds{low,medium,high}` dans les DEUX
  métas ; `MlLookalikeEngine.setSeverity()` (seuil par mode — low partage celui de medium —
  + cap P2 en low) ; ventilation bannière/interstitiel ajoutée à eval-system (« niveaux ») ;
  `controller.setSeverity()` → `Engine.setSeverity?` ; `platform/shared/severity.ts` (lecture
  init + storage.onChanged, testé) branché dans les deux entrées ; `SEVERITY=` sur eval-system
  et warning-preview ; UI renommée Protection/Réduite/Modérée/Renforcée + tooltip (i) réécrit.
  Chiffres = Décisions. medium ≡ avant PAR CONSTRUCTION (seuil medium bit-identique au
  `threshold` historique, test unitaire d'équivalence sans setSeverity).
  Validation navigateur = avec la tâche 0 (changer le mode dans le popup → vérifier le
  changement de verdict sans recharger l'extension).
- **Interstitiel rouge + bannière caution restylés charte ✅** (2026-07-09, début du polish
  Phase 6) : couleurs-signal conservées (rouge/ambre). Interstitiel : bandeau de marque
  `#211a3a` (fond exact de `wordmark-dark.png` → logo sans boîte) + mascotte
  `fish_hesitating.png` (~150px) qui REMPLACE le ⚠️ (aussi retiré du titre allowlisted dans
  `warning.js`) ; dégradé de fond rouge→pourpre-noir, mêmes IDs/contrat JS, 4 états vérifiés
  en capture headless Chrome. Bannière (`ui/banner.js`) : mascotte `fish_wondering.png`
  (34px, `runtime.getURL`, déjà couverte par `web_accessible_resources`) + « Savvy Fish : »
  en gras remplacent le ⚠️, dégradé ambre VERTICAL (demande utilisateur), encre de marque
  `#12232e`, boutons pill, groupe poisson+message insécable au wrap ; styles inline
  uniquement (pas de `<style>` injecté), contrat privacy/UX intact (✕ = affichage courant).
  Popup jugé très bien TEL QUEL (décision utilisateur 2026-07-09 — ne pas le restyler) :
  le polish visuel Phase 6 est CLOS ; restent copy final + centralisation palette (tâche 2).
  Détail = `ui/README.md`.
- **L10n EN ✅ CODE** (2026-07-09) : `ui/i18n.js` = SOURCE UNIQUE du copy fr/en des 3 surfaces
  (le français cuit dans popup.html/warning.html/banner.js n'est que le repli pré-JS, toujours
  réécrit depuis le dictionnaire) + `PGI18N.reason()` qui traduit À L'AFFICHAGE les phrases
  reason/detail rendues en français par le background (table exacte + motifs pour les details
  interpolés ; phrase inconnue = affichée telle quelle — le background reste NON lang-aware,
  aucun message, conforme « réglages = storage direct »). Sélecteur Langue du popup CÂBLÉ
  (`phishguard.lang`, bascule EN DIRECT via `applyLang`) ; autres surfaces = au chargement
  suivant ; `?lang=en` sur les aperçus standalone. Chargement : `<script>` avant popup.js/
  warning.js, 1ʳᵉ entrée `content_scripts` des DEUX manifests (avant banner.js), ajouté à
  `UI_RUNTIME` (build-ext) + `web_accessible_resources`. `test/i18n.test.ts` VERROUILLE les
  phrases de `reasonText()` sur le dictionnaire (changer le copy FR casse le test au lieu de
  dégrader l'anglais en silence) ; les details moteurs ne sont que MIROIR (dérive ⇒ EN retombe
  au français). Reliquat assumé : tooltip du badge (`surface.ts`) reste français. Vérifié en
  headless Chrome (6 scénarios fr/en, dont reason+percentile ML traduits et variante
  allowlisted) ; navigateur réel = avec la tâche 0. Détail = `ui/README.md` (« Language »).
- **Outillage corpus URL ✅** (2026-07-09/10, tâche 8) : `tools/dump-phishing-registrables.ts`
  (`npm run data:url:purge`) + `train/ingest_cc_urls.py` (DuckDB sur l'index parquet
  Common Crawl : vetting Tranco − purge, cap 10/eTLD+1 par hash déterministe
  `hash(url‖seed)` = reproductible, trim à 3× le phishing, meta de provenance avec stats
  structurelles des deux classes). Durci après incidents réels : **CC bride l'IP après
  ~10 Go (~100 Ko/s, requêtes DuckDB « pendues » 3 h)** → gate de débit au démarrage
  (refuse de tourner bridé), watchdog 15 min/shard (`con.interrupt()`), arrêt propre si
  bridage détecté en cours de run, URL RECONSTRUITE depuis les colonnes légères (~2× moins
  d'octets ; auto-validée vs colonne `url` au démarrage : 3/20000 écarts). Équilibre
  structurel vérifié au smoke test (légit 95,8 % avec chemin vs phishing 75,6 % — pas
  d'artefact « chemin ⇒ phishing »). Doc = `train/README.md` « URL-level corpus ».
- **Barre « Vérifier une adresse » dans le popup ✅ CODE** (2026-07-11) : l'utilisateur
  tape une URL douteuse AVANT de cliquer → message `phishguard:check-url` → le contrôleur
  passe l'entrée (schéma `https://` préfixé si absent ; non-analysable ⇒ `{level:"invalid"}`)
  dans le MÊME `evaluateUrl` que la navigation (allowlist + P3 + moteurs, 100 % local,
  AUCUNE permission ajoutée) SANS effet de bord (ni cache verdict, ni badge). Rendu = une
  ligne colorée sous la barre : vert « rien de suspect » / ambre prudence + reason / rouge
  danger + cause (reason ; percentile ML ajouté si le signal primaire est le ML). Bouton =
  `fish_search.png` (PNG unique, valable pour les deux thèmes). Copy fr/en dans `i18n.js`
  (clés `check*`), aperçu standalone `?checklevel=…`, tests contrôleur ajoutés.
  Validation navigateur = avec la tâche 0. Détail = `platform/README.md` (contrat) +
  `ui/README.md`.
- **Outils de liste dans le popup ✅ CODE** (2026-07-12) : Exporter (.json) / Importer /
  Vider sous « Ma liste de confiance » — 3 messages `phishguard:allowlist-{export,import,
  clear}` (contrat = `platform/README.md`). Export = les DEUX niveaux (`trusted` +
  `overrides`, enveloppe format/version/date ; format possédé par `user-allowlist.ts`,
  `parseAllowlistExport` nettoie/valide). Import = FUSION jamais destructive (fichier non
  conforme ⇒ « Fichier invalide » ; une entrée override RETROUVE son niveau renforcé —
  restauration de sauvegarde, la friction a été payée à la création). Vider = les deux
  niveaux, confirmation INLINE (confirm() natif peu fiable en popup) ; Exporter/Vider
  grisés liste vide. Copy fr/en i18n.js (`list*`/`clear*`/`import*`). **Import routé par
  ONGLET** (retour navigateur 2026-07-12 : le sélecteur de fichier natif FERME le panneau
  — l'événement change meurt, « rien n'est importé » ; pattern standard type uBlock) :
  le bouton du popup ouvre `popup.html?import=1` dans un onglet (colonne centrée, hint,
  focus), seul cet onglet (ou l'aperçu standalone) pilote le `<input type=file>`.
  Export/Vider restent dans le popup (aucune boîte de dialogue, validés navigateur
  2026-07-12). Vérifié en capture headless (3 états × clair/sombre + mode onglet).
- **CNN URL entraîné + évalué + gardé ✅** (2026-07-11→12, tâche 8 ; doc =
  `train/README.md` « Split + training (URL family) ») : corpus CC validé (checklist —
  2 367 156 légit = 3× les 789 052 phishing http(s), 503k eTLD+1, équilibre structurel
  sain) ; split URL groupé COORDONNÉ avec la famille hostname (`npm run data:url:split`,
  même FNV-1a/SEED=42/TEST_PCT=20 sur le registrable ⇒ même côté par construction,
  vérifié exhaustivement : 0 conflit ; filtre non-http(s) `HTTP_ONLY=1`) ;
  `bash train/run-url-train.sh` = pipeline complet (~4 h réelles : ingest → features
  (assets hostname-train RÉUTILISÉS) → train `ART_PREFIX=cnn_url URL_LEN=256 EPOCHS=12`
  → éval → garde-fou A/B gated). **Test disjoint 621 185 URLs : AUC 0,996 ; à
  précision ≥ 0,99 : rappel 85,1 %, FPR 0,27 %, seuil 0,976** (vs CNN domaines
  0,919/46,3 % — les chemins portent le signal) ; méta écrite (threshold, thresholds
  {high 0,824, medium/low 0,976}, logit_percentiles). Garde-fou A/B (étape 6/6,
  `train/ab_url_guard.py`) : homepage `host/` 0/20 000 ≥ seuil (GATE), `/about`
  17/20 000, host SANS slash 99,3 % ≥ seuil = forme OOD interdite au moteur (cf.
  tâche 8, contrat d'entrée). Pièges résolus au passage : mémoire train 3,16 M ×
  L=256 sur 15 Go (CSV float32, tenseurs char uint8, val batchée — numérique
  inchangée pour la famille hostname), `PYTHONUNBUFFERED=1` dans le runbook (sinon
  les epochs restent en tampon derrière `tee`), le script épingle `.venv/bin/python3`
  (l'activation shell n'est plus requise). Famille hostname strictement intacte.
- **CNN URL câblé ✅ CODE** (2026-07-12, tâche 8 — contrat/chiffres = Décisions
  « CNN URL ») : moteur `core/engines/ml-url.ts` + `EngineDeps.mlUrl` (buildEngines) ;
  chargeurs : `loadUrlModel()` (eval), `load-deps.ts` + `DATA_PATHS`/`build-ext`
  (l'extension embarque `data/cnn_url_{model,meta}.json`, extracteur PARTAGÉ avec le
  CNN domaines) ; branché dans run-eval, eval-system (compteurs ml-url dédiés +
  `ML_URL=0` pour l'AVANT/APRÈS), warning-preview ; `setSeverity` propagé par le
  contrôleur (générique). UI : reason `ml.url` (« L'adresse de cette page ressemble
  à celles de pages d'hameçonnage connues. ») + EN dans i18n.js, detail P4 =
  MÊME phrase que le ML domaines (traduction gratuite). Tests : `test/ml-url.test.ts`
  (garde de forme incluant la forme OOD, entrée = rawUrl EXACTE — invariant miroir
  de `mlInputUrl` —, jamais block seul dans TOUS les modes, silencieux près du seuil,
  corroboration noisy-OR, P4) + load-deps/i18n/warning verrouillés. `npm run check`
  vert, banc hostname bit-identique. Validation navigateur = tâche 0/8.
