# PhishGuard — contexte projet

Extension anti-phishing **cross-browser** (Chrome MV3 + Firefox), **privacy-first** :
principe directeur = "la navigation normale ne quitte jamais l'appareil". Monorepo
TypeScript strict, ESM NodeNext. Interlocuteur francophone (réponds en français).
Machine : Ubuntu/ThinkPad, `python3` (jamais `python`), venv `.venv`.

## Commandes
- `npm run check` = typecheck + tests + build blocklist + eval. **Doit passer avant de conclure une tâche.**
- `npm test`, `npm run typecheck`, `npm run eval`, `npm run eval:firefox`
- `npm run eval:system` — combiné. Env : `KANON=1` (k-anonymity), `ML_THRESHOLD=`,
  `ML_MODEL=lightgbm|cnn` (backend), `EVAL_LIMIT=` (sous-échantillon pour le CNN pur-TS, lent).
- `npm run eval:errors` (analyse d'erreurs), `npm run build:kanon`, `npm run kanon:server`
- Données : `npm run data:split`, `data:prepare` ; pipeline réel : `bash train/run-split-eval.sh`
- UX : `npm run ui:warning-preview -- "<url>" [--allowlisted]` (ou `ALLOWLISTED=1`, immunisé npm) —
  passe l'URL dans le vrai moteur, imprime le `file://…/warning.html?…` à ouvrir (validation manuelle).
- Entraînement (`.venv`, `python3`) : `python3 train/train.py` (LightGBM),
  `python3 train/train_cnn.py` (CNN, voir `train/README.md`),
  `MODEL=lightgbm|cnn|both python3 train/evaluate.py` (chiffre décisif).

## Architecture
- `core/` browser-agnostic : `normalize.ts` (PSL via tldts + skeleton), `skeleton.ts`
  (punycode + confusables), `distance.ts` (Damerau-Levenshtein/OSA), `brands.ts`
  (marques protégées + lexiques affix/lure + `isKnownLegitDomain`), `bloom.ts`,
  `canonicalize.ts` (clés full/hostPath/host), `score.ts` (noisy-OR ; seuils verdict
  caution 0.4 / block 0.75 / gate 0.35), `orchestrate.ts` (normalize → [BYPASS ALLOWLIST
  asymétrique] → moteurs ouverts → PORTE PRIVACY → moteurs gated → verdict). `types.ts` :
  `Engine.bypassableByAllowlist` (requis), `Verdict.userAllowlisted?`, interface `Allowlist`.
- `core/engines/` : `lookalike.ts` (déterministe, court-circuite known-legit),
  `ml-lookalike.ts` (court-circuite known-legit ; passe `rawUrl` au CNN), `blocklist.ts`
  (Bloom, mayLeakData=false), `blocklist-kanon.ts`, `cert.ts` (gated), `index.ts`
  (factory `buildEngines`). `separator-swap.ts` = **DÉSACTIVÉ** (voir Tâches).
- `core/lookalike/features.ts` : **19 features** (dont `risky_tld`), `FEATURE_NAMES` = ordre
  figé. SEUL endroit où les features sont calculées.
- `core/ml/` : `tree-model.ts` (évaluateur LightGBM pur-TS + interface
  `Classifier.predict(features, url?)`), `char-encoding.ts` (URL → indices caractères pour
  le CNN, miroir de `train/char_encoding.py`), `cnn-model.ts` (évaluateur CNN hybride pur-TS).
- `core/kanon/` : `hash.ts`, `confirmer.ts` (`LocalConfirmer` offline / `HttpConfirmer`
  backend `/v1/hashes?prefix=`), `blocklist-kanon.ts`.
- `platform/shared/` : `onnx-classifier.ts` (LightGBM) + `onnx-cnn-classifier.ts` (CNN),
  les deux via `onnxruntime-web` (import dynamique) ; `user-allowlist.ts` (`UserAllowlist` :
  miroir mémoire Set + `browser|chrome.storage.local`, resync `onChanged`, `has()` synchrone,
  API has/add/remove/list ; sans navigateur → pur-mémoire) ; `warning.ts` (glue interstitiel
  testable : `pickPrimarySignal`/`reasonText`/`buildWarningUrl`) ; `surface.ts` (glue bannière/
  popup/badge : `badgeForVerdict`/`verdictReason`/`surfaceQuery`) — tous CONSOMMENT le `Verdict`.
  `platform/chrome|firefox/`. `ui/` HORS typecheck (rendu brut : `warning.{html,js}` interstitiel,
  `banner.js`+`banner-demo.html` bannière caution, `popup.{html,js}` ; guide designer = `ui/README.md`).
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
- **Cert** : Firefox lit le cert en local (zéro fuite) ; Chrome via CT logs (fuite) → GATED.
  Firefox plus capable que Chrome (lecture cert locale).
- **Signaux hors-URL = "zéro requête externe, JAMAIS"** (choix tranché) : seulement cert local
  (Firefox), schéma HTTP/HTTPS, et bases locales. **WHOIS hors périmètre** (fuite). Pas de
  modèle de réputation entraîné (données périssables : un phishing meurt en heures/jours).
  Tout signal cert reste **corroboratif/gated, jamais bloquant seul** (Let's Encrypt rend
  "cert récent / HTTPS valide" faible : tout site neuf légitime en a un).

## Invariants (règles dures)
- Réponds en français. `python3`, jamais `python`. `npm run check` doit passer avant de conclure.
- Ne JAMAIS réintroduire de skew train/serve (features en TS uniquement ; encodage CNN défini une fois).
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
  5,8 %) : candidat fallback/retrait.
- **CNN hybride** (~47,5k params, ONNX 188 Ko, **EPOCHS=12** — plateau val_AUC à ~11) :
  AUC **0.919** ; à precision 0.99 → seuil ~0.991, rappel **0.463**. **Seul backend ML viable**
  (il lit les caractères, signal lexical réel).
- **Système combiné** (eval:system) : LightGBM 0.923 / 0.058 ; CNN **0.982 / 0.467**, FPR 0.9 %.
  Déterministe ~3,5 %, blocklist ~0 sur test disjoint (normal, sa valeur = fraîcheur en prod).
- **Plafond URL honnête** : CNN ~0.92 d'AUC / ~47 % de rappel système à haute précision, quel que
  soit le corpus honnête (union vs Umbrella seul : équivalent) ; le gain « époques » est épuisé.
  Leviers restants : blocklist fraîche en prod, cert local, correctifs FP — pas une feature de plus.
- **FP devenus visibles** avec le légitime sous-domainé : `lookalike.subdomain_brand` bloque seul
  des sites légitimes (marque en sous-domaine, ex. apple.stackexchange.com — correctif à faire) ;
  FP Bloom réels ~0,2 % (bloom du vrai train) → k-anonymity requis en prod (un FP blocklist est
  in-silençable par design : asymétrie allowlist).

## Tâches à venir
1. **Strate 1 — enrichir le moteur cert (Firefox)** : âge du cert + émetteur/auto-signé, règles
   DÉTERMINISTES, signal **corroboratif/gated jamais bloquant seul**, zéro requête. Test crucial :
   cert récent Let's Encrypt sur site banal → ne bloque RIEN. (Non mesurable en offline : le cert
   se lit en direct sur site vivant → validation par usage réel.)
2. **Phase 5 — UX** ✅ (voir `phase5-tasks.md`) : 5.1 allowlist + bypass asymétrique, 5.2
   interstitiel de blocage, 5.3 bannière `caution` + popup + badge — tous faits. Reste
   (post-phase, cf. fin de `phase5-tasks.md`) : usage réel ~1 semaine → calibrer seuils
   `caution`/ML selon ressenti, décider ce qui mérite du polish en Phase 6.
3. **Phase 6 — distribution** : Chrome Web Store + AMO, permissions minimales, politique privacy
   explicite ("aucune donnée de navigation ne quitte la machine").
4. (Optionnel) Réactiver `separator-swap` si corpus dédié dispo. Règle prête : préfixe avant le
   1er tiret ∈ `SUBDOMAIN_PREFIXES`, domaine swappé ∈ `legit.txt` complet, original non légitime.
   Désactivé car rappel 0 % sur PhishTank (cible = universités/hôpitaux, absents du corpus).
5. ✅ CNN `EPOCHS=12` fait (2026-07 : +4,9 pts rappel, plateau atteint — ne pas pousser plus loin).
6. Correctifs FP (cf. `remarques.md`) : `lookalike.subdomain_brand` ne doit plus bloquer seul
   (sibling suspect requis ou dégradation caution si registrable populaire) ; passer le
   blocklist en k-anonymity par défaut en prod (FP Bloom ~0,2 % in-silençables sinon).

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
`popup.{html,js}` bruts ; seuil caution repérable dans `score.ts` ; content-script sans lecture DOM).
