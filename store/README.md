# Dépôt sur les stores — Chrome Web Store & Firefox Add-ons (AMO)

**RÉF unique pour la publication.** Tout ce que les deux formulaires réclament est ici : quoi
zipper, quoi écrire, quoi répondre. Documents publics associés : `../PRIVACY.md` (à héberger à
une URL publique — les deux stores la réclament) et `../LICENSE` (GNU GPL v3).

---

## 1. Identité — figée, ne pas y toucher

| Champ | Valeur | Remarque |
| --- | --- | --- |
| Nom public | **Savvy Fish** | `phishguard` reste le nom de code interne (clés de storage, `package.json`) — sans conséquence, mais à signaler aux relecteurs pour éviter la confusion. |
| Version | **0.9.x** en privé, **1.0.0** réservée au lancement public | ⚠️ Un numéro envoyé à AMO est **brûlé à vie**, canal *unlisted* compris. |
| Id Firefox (gecko) | `{04ac9e5e-ba31-406f-80b7-8de7e3851053}` | ⚠️ **IRRÉVERSIBLE** une fois publié : le changer = nouvelle extension, les installés ne reçoivent plus de mises à jour. Ne jamais le régénérer. |
| Données (Firefox) | `gecko.data_collection_permissions.required = ["none"]` | **Obligatoire chez AMO** depuis 2026 (consentement données intégré). `none` = ne collecte/transmet rien — vrai chez nous. Sans cette clé, AMO rejette : « property is required ». Côté CWS : déclaré dans le formulaire (§5), aucune catégorie cochée. |
| Id Chrome | attribué par le store | Rien à faire. |
| Contact / compte dev | notphished@protonmail.com | Compte AMO **et** compte CWS (ce dernier coûte 5 $, une fois). |
| Licence | **GPL-3.0-or-later** | À sélectionner aussi dans le formulaire AME de soumission des sources. |

---

## 2. Le paquet — ce qui part réellement au store

**Le dépôt n'a rien à voir avec le paquet.** Ce qui est publié, c'est `dist/<browser>/` seul :
**~3,9 Mo zippé** (limite AMO : 200 Mo — on est 50× en dessous). Les 3,9 Go du dossier de travail
sont du développement pur (`train/data`, `.venv`, `.git`, `node_modules`) et ne sont **jamais**
copiés par `build:ext`.

```bash
FEED_FILE=train/data/blocklist-feed.alive.txt npm run build:kanon   # blocklist fraîche
npm run build:ext                                                   # → dist/chrome + dist/firefox

cd dist/firefox && zip -qr9 ../savvyfish-firefox-0.9.0.zip . && cd -
cd dist/chrome  && zip -qr9 ../savvyfish-chrome-0.9.0.zip  . && cd -
```

⚠️ **Zipper depuis l'intérieur du dossier** : le `manifest.json` doit se trouver à la racine de
l'archive, pas dans un sous-dossier.

Contenu du paquet (12 entrées) : `manifest.json`, `background.js` (bundle esbuild de `core/` +
`platform/shared/`), `ui/` (popup, interstitiel, bannière, i18n + `ui/assets/`) et `data/` (5,3 Mo)
= les artefacts moteurs : `kanon.bin` (blocklist compilée, 1,8 Mo), `popular-domains.json` (1,5 Mo),
les deux modèles CNN (~1 Mo chacun) et leurs métadonnées.

**`train/data` est une entrée de _build_, jamais d'exécution** : `tranco.txt` et `phishing.txt`
servent à **pré-calculer** `data/popular-domains.json` ; les feeds servent à compiler `kanon.bin`.
Aucun feed brut, aucun corpus, aucune liste Tranco n'est embarquée.

---

## 3. Le zip des sources (obligatoire chez AMO)

AMO exige le code source dès que le code livré est **généré par un outil de build** — c'est notre
cas (esbuild), même sans minification. Bonne nouvelle : **le dépôt est reproductible tel quel**.
Tout ce que le build réclame est versionné (vérifié 2026-07-13) : les modèles
(`train/artifacts/cnn_{model,meta}.json`, `cnn_url_{model,meta}.json`, `feature-assets.json`), le
feed alive-checké (`train/data/blocklist-feed.alive.txt`) qui alimente `build:kanon`, ainsi que
`phishing.txt` et `tranco.txt` dont `build-ext` dérive `popular-domains.json`.

**Jeu de sources MINIMAL (validé 2026-07-14 : reconstruit l'extension byte-identique, cf. plus
bas).** ~37 Mo décompressé, ~15 Mo zippé. Recette exacte (ce que produit `dist/packages/
savvyfish-sources-<ver>.zip`) : tout le dépôt SAUF les gros dossiers non lus par le build —
`node_modules/`, `.venv/`, `venv/`, `.git/`, `dist/`, `screenshots/`, `.aider*`, `__pycache__/`,
`*.log` — et **tout `train/data/` SAUF** les quatre entrées que le build lit vraiment :
`tranco.txt`, `phishing.txt`, `blocklist-feed.alive.txt`, `feeds-extra/`. Les artefacts modèles
restent (`train/artifacts/*.json`) ; les sorties d'éval lourdes et inutiles au build sont retirées
(`*pr_curve.csv`, `*.onnx`). Les modèles ML sont fournis comme **artefacts pré-calculés** (JSON de
poids) : AMO n'exige pas de les réentraîner depuis le corpus (impraticable, et hors du chemin qui
génère `background.js`).

**Byte-identité vérifiée** : rebuild du jeu minimal ⇒ `background.js` identique au paquet livré, à
l'exception des commentaires `// node_modules/…` d'esbuild — et encore, uniquement si l'on bricole
`node_modules` en lien symbolique (chemin absolu résolu). Un vrai `npm ci` crée un dossier réel ⇒
chemins relatifs propres ⇒ **strictement byte-identique**. La promesse des notes aux relecteurs (§7)
tient donc littéralement.

**Instructions de build à coller dans le formulaire AMO :**

> Environment: Node.js 20+, Linux. No network access is required.
>
> ```
> npm ci
> FEED_FILE=train/data/blocklist-feed.alive.txt npm run build:kanon
> npm run build:ext:firefox
> ```
>
> The submitted package is the contents of `dist/firefox/`. `background.js` is produced by esbuild
> (bundling `platform/firefox/background.ts` with `core/` and `platform/shared/`); it is **not
> minified**, so it can be read directly. The build is deterministic: the same sources produce a
> byte-identical bundle. The `data/` files are pre-computed artifacts (machine-learning models and
> a compiled blocklist), not code.

---

## 4. La fiche — textes prêts à coller

### Champs AMO — versions déposées (validées 2026-07-14, longueurs comptées)

**Summary** *(AMO, 250 max — 236 car. ; sert AUSSI au relecteur pour tester l'add-on : dit quoi +
comment + le test hors-ligne)*

> Savvy Fish détecte les sites d'hameçonnage et vous alerte avant que vous ne saisissiez vos identifiants. Toute l'analyse se fait sur votre appareil : aucune donnée envoyée, aucune requête réseau. La détection fonctionne même hors ligne.

**Description** *(AMO — 250 premiers car. porteurs, puis renvoi au site)*

> Savvy Fish repère les sites d'hameçonnage (phishing) et vous prévient avant que vous ne saisissiez quoi que ce soit — sans jamais rien envoyer sur Internet. Les modèles de détection et la liste des sites malveillants sont embarqués dans l'extension : l'analyse est 100 % locale, en quelques millisecondes. Aucun serveur, aucune requête réseau, aucun compte, aucune collecte de données.
>
> Vous pouvez le vérifier : passez en mode avion et collez une adresse suspecte dans la barre « Vérifier une adresse » — le verdict tombe quand même.
>
> Fonctionnalités, captures d'écran et politique de confidentialité : https://savvyfish.eu

⚠️ Le lien `savvyfish.eu` (racine) doit présenter l'extension — un relecteur peut cliquer. Langue
de la fiche = français (défaut, cohérent avec le manifest) ; ajouter une locale EN pour élargir
l'audience (versions EN plus bas). **Prochaine version : re-vérifier les 250 car. si on retouche.**

### Variantes marketing (réserve — descriptions plus longues, features détaillées)

**Résumé court** *(CWS : 132 caractères max ; AMO : 250)*

- **FR** — Anti-hameçonnage privacy-first : l'analyse se fait sur votre appareil. Aucune donnée envoyée, aucune requête réseau.
- **EN** — Privacy-first anti-phishing: analysis happens on your device. No data sent, no network requests, ever.

**Description longue — FR**

> Savvy Fish repère les sites de hameçonnage (phishing) et vous prévient avant que vous ne saisissiez
> quoi que ce soit — sans jamais rien envoyer sur Internet.
>
> **La navigation ne quitte jamais votre appareil.** C'est le principe de départ, pas une option.
> Les modèles de détection et la liste des sites malveillants sont embarqués dans l'extension :
> l'analyse d'une adresse se fait entièrement en local, en quelques millisecondes. Savvy Fish n'a pas
> de serveur, ne fait aucune requête réseau, ne collecte rien, ne vend rien, et ne vous demande aucun
> compte. Vous pouvez le vérifier : passez en mode avion, collez une adresse suspecte dans la barre
> « Vérifier une adresse », le verdict tombe quand même.
>
> **Ce qu'il détecte**
> • Les imitations de marques (paypa1.com, apple-verify.xyz…) et les adresses trompeuses par
>   construction (adresse IP déguisée, redirection cachée, faux domaine glissé avant un « @ »).
> • Les sites signalés dans les listes publiques de hameçonnage.
> • Les adresses qui *ressemblent* à celles des campagnes connues, via deux modèles d'apprentissage
>   automatique entraînés sur des centaines de milliers d'exemples.
> • En renfort, sur une page déjà suspecte : un formulaire de mot de passe qui envoie vos données
>   ailleurs, ou une marque connue usurpée dans le titre.
>
> **Ce qu'il vous laisse décider**
> • Trois niveaux de protection, réglables à tout moment.
> • Une liste de confiance : un domaine que vous connaissez, vous pouvez le faire taire d'un clic —
>   et l'exporter, l'importer ou l'effacer quand vous voulez.
> • Une pause d'une heure, si l'extension vous gêne, plutôt que de la désinstaller.
> • Français et anglais, thème clair et sombre.
>
> Logiciel libre (GNU GPL v3). Politique de confidentialité : https://savvyfish.eu/PRIVACY.md

**Description longue — EN**

> Savvy Fish spots phishing sites and warns you before you type anything — without ever sending
> anything over the Internet.
>
> **Your browsing never leaves your device.** That is the founding principle, not an option. The
> detection models and the malicious-site list are bundled inside the extension: an address is
> analysed entirely locally, in a few milliseconds. Savvy Fish has no server, makes no network
> requests, collects nothing, sells nothing, and asks for no account. You can check for yourself:
> switch to airplane mode, paste a suspicious address into the "Check an address" bar — you still
> get a verdict.
>
> **What it catches**
> • Brand impersonation (paypa1.com, apple-verify.xyz…) and addresses that are deceptive by
>   construction (disguised IP address, hidden redirect, fake domain slipped in before an "@").
> • Sites listed in public phishing feeds.
> • Addresses that *look like* those of known campaigns, via two machine-learning models trained on
>   hundreds of thousands of examples.
> • As back-up, on an already-suspicious page: a password form that submits your data elsewhere, or
>   a well-known brand impersonated in the title.
>
> **What it leaves up to you**
> • Three protection levels, adjustable at any time.
> • A trust list: a domain you know, you can silence in one click — and export, import or erase it
>   whenever you like.
> • A one-hour pause, if the extension gets in your way, rather than uninstalling it.
> • English and French, light and dark themes.
>
> Free software (GNU GPL v3). Privacy policy: https://savvyfish.eu/PRIVACY.md

**Catégorie** : Sécurité / Confidentialité (« Privacy & Security ») sur les deux stores.

---

## 5. Chrome Web Store — le formulaire

Rédigé **en anglais** (l'équipe de relecture travaille en anglais), même si le formulaire s'affiche
en français. Chaque champ est plafonné à **1 000 caractères** — les textes ci-dessous tiennent
(le plus long, l'accès hôte, fait 819 car.).

**Objet unique (« single purpose »)** — à coller tel quel :

> Savvy Fish détecte les sites d'hameçonnage et vous alerte avant que vous ne saisissiez vos
> identifiants. Toutes les vérifications se font localement, sur l'appareil.

**Justification de chaque permission** — une phrase par permission. ⚠️ Le CWS réclame AUSSI une
justification d'**« autorisation d'accès à l'hôte »** : chez nous elle ne vient pas de
`host_permissions` (absent du manifest Chrome) mais des `content_scripts.matches`
(`http://*/*`, `https://*/*`) = `ui/banner.js`. Elle est **irréductible** : la bannière doit
s'afficher seule sur une page signalée, donc `activeTab` (geste utilisateur uniquement) ne peut pas
la remplacer. Elle déclenche une relecture humaine approfondie → voir les notes du §7.

| Permission | Justification à coller |
| --- | --- |
| `webNavigation` | This is the extension's core function. It listens to webNavigation.onCommitted (main frame) to learn the URL of the page the user is navigating to, so that URL can be analysed before the user interacts with the page. The analysis is entirely local: the URL is checked against machine-learning models and a blocklist that are bundled inside the extension package. Without this permission the extension has nothing to check. URLs are held in memory only and are never transmitted; the extension makes no network requests at all. |
| `storage` | Stores the user's own settings (theme, language, protection level, pause expiry) and the user's trust list of allowed domains. Everything is kept in local storage (storage.local) on the device: nothing is synced, nothing is transmitted. The extension has no server and makes no network requests. |
| `activeTab` | Used only to identify the tab the user is currently looking at when they open the extension popup, so the popup can show that tab's protection status and act on that tab if the user asks (trust this site, go back, close the tab). It is not used to read page content. |
| Accès à l'hôte | The host match pattern (http://*/*, https://*/*) comes from a single content script, ui/banner.js. Phishing can be hosted on any domain, so no narrower pattern is possible: we cannot know in advance which sites need checking. The content script does two things. (1) It displays the in-page caution banner when the URL analysis flagged the page. (2) On explicit request from the background script — which happens only for a page already scored as suspicious by the URL analysis — it reports two structural facts about the DOM: whether a password form submits to a different registrable domain, and whether a known brand name appears in the &lt;title&gt;. On an ordinary page it does nothing. It never reads page content, form values or keystrokes, and it never sends anything anywhere: the extension makes no network requests. |

**Code distant** : répondre **« Non »** — vrai et mécaniquement vérifiable (§7). Justification :

> All executable code is packaged inside the extension: no external `<script>` tags, no remotely
> fetched modules, no `eval()`, no Wasm. The large `data/*.json` files are pre-computed artifacts
> (machine-learning model weights and a compiled blocklist), read as data and interpreted by bundled
> JavaScript — they are not code and are not executed.

**Déclaration d'usage des données (« Data usage »)** — ⚠️ **cocher DEUX cases**

| Case | Cocher ? | Pourquoi |
| --- | --- | --- |
| **Historique Web** | **OUI** | On lit l'URL de chaque navigation (`webNavigation`) et le titre de la page (faits DOM) — définition littérale de Google (« pages consultées […] comme le titre de la page »). |
| **Contenu du site Web** | **OUI** | Les deux faits DOM sur page déjà suspecte : l'attribut `action` d'un formulaire de mot de passe (lien hypertexte) et le `<title>` (texte). |
| Informations d'authentification | non | On ne lit JAMAIS la valeur des champs, ni les frappes clavier. |
| PII / santé / finances / communications / localisation / activité utilisateur | non | Rien de tout cela n'est lu (aucun clic, défilement ni frappe enregistrés ; aucune requête ⇒ aucune IP). |

Puis **cocher les trois certifications** (ne pas vendre les données, ne pas les utiliser à des fins
sans rapport avec l'objet unique, ne pas s'en servir pour la solvabilité) : toutes vraies.

**Pourquoi Chrome coche deux cases et Firefox déclare `none`** (ce n'est pas une incohérence) : AMO
définit la collecte par la **transmission** (`data_collection_permissions.required = ["none"]` = on
n'envoie rien — vrai), le CWS par la **manipulation**, locale comprise. `../PRIVACY.md` contient une
section (« Ce que dit la fiche du Chrome Web Store ») qui l'explique à l'utilisateur, pour qu'il ne
lise pas « collecte : historique Web » sur la fiche en croyant la politique menteuse.

**URL de la politique de confidentialité** : obligatoire — le CWS la réclame dès qu'une extension
*traite* l'activité de navigation, même entièrement en local. Héberger `../PRIVACY.md`.

---

## 6. AMO — le formulaire

- **Licence** : GNU General Public License v3.0 (or later).
- **Politique de confidentialité** : la même URL que ci-dessus.
- **Code source** : téléverser le zip décrit en §3, avec les instructions de build.
- **Canal** : *unlisted* pour les builds d'essai signés (installables durablement, contrairement
  aux extensions temporaires qui disparaissent au redémarrage de Firefox) ; *listed* pour la 1.0.0.

⚠️ Attendre une **relecture humaine** : `webRequestBlocking` + `<all_urls>` sont des permissions
sensibles, elles sortent l'extension du circuit automatique. Les notes ci-dessous sont faites pour
ça.

---

## 7. Notes aux relecteurs — à coller dans « Notes for reviewers »

> **Savvy Fish is an anti-phishing extension that makes no network requests at all.**
>
> Everything a reviewer would normally worry about with `<all_urls>` — data exfiltration, tracking,
> remote code — does not apply here, and this is mechanically verifiable in the submitted package:
>
> ```
> grep -E "https?://" background.js
> ```
>
> The only matches are URL-scheme regexes and the `webRequest` filter pattern. **There is no server
> address anywhere in the code.** The only `fetch()` calls in `background.js` target
> `runtime.getURL(...)`, i.e. files packaged inside the extension itself (`data/`).
>
> **Why the broad host permissions:** phishing can be hosted on any domain, so the extension must be
> able to read the URL of any page the user navigates to. It uses that access to read the address —
> nothing else. It never reads page content during ordinary browsing.
>
> **Why `webRequestBlocking` (Firefox only):** it lets the verdict be issued *before* the malicious
> page loads, so the user never sees it, not even for a flash. The Chrome build has no equivalent
> and uses `webNavigation` + a redirect instead.
>
> **The one content script** (`ui/banner.js`) runs on all pages, but on an ordinary page it does
> nothing at all: it only reads two structural facts about the DOM (does a password form submit to a
> foreign domain; does a known brand name appear in the `<title>`) **when the background script
> explicitly asks it to**, which happens only for a page already scored as suspicious by the URL
> analysis. It never reads page content, form values, or keystrokes. See `collectDomFacts` in
> `ui/banner.js`.
>
> **The large `data/*.json` files** are pre-computed artifacts, not code: two small character-level
> CNN classifiers (~47k parameters each, exported as plain JSON weight arrays), a compiled blocklist
> (`kanon.bin`), and a list of popular domains. They are read at start-up and interpreted by a pure
> TypeScript evaluator (`core/ml/cnn-model.ts`). **No remote code, no `eval`, no WASM.**
>
> **Naming:** the internal code name is `phishguard` (npm package name, `storage` keys, message
> names). The product name is Savvy Fish. Same thing.

---

## 8. Captures d'écran

Le CWS demande au moins une capture **1280×800** (max 5) ; AMO les recommande fortement. Pas besoin
de publier l'extension pour les faire : le popup, la bannière et l'interstitiel rendent exactement
les mêmes pixels en extension non empaquetée.

À montrer, dans cet ordre (du plus parlant au plus technique) :
1. L'interstitiel rouge sur un site de hameçonnage — le produit en action.
2. Le popup, état « rien de suspect », avec la barre « Vérifier une adresse ».
3. La bannière ambre de prudence sur une page douteuse.
4. La sous-vue Paramètres (protection, thème, langue) — montre le contrôle laissé à l'utilisateur.
5. **La preuve** : outils de développement, onglet Réseau, zéro requête — ou le verdict rendu en
   mode avion.

⚠️ **JAMAIS de site légitime dans les captures 1 et 3.** Le résiduel FP « token aléatoire sur
hébergeur mutualisé » (cf. CLAUDE.md) peut faire sortir un vrai site en rouge/orange :
`osv5m.github.io` (papier CVPR d'un labo INRIA) est passé à travers en première prise — afficher
ça sur la fiche = publicité pour le pire bug + site nominatif de chercheurs traité de dangereux.

**Recette reproductible (self-host, verdict RÉEL sur contenu local inoffensif — le moteur ne juge
que l'URL).** Un domaine mort ne se charge pas → ni bannière ni interstitiel ; il faut donc un hôte
qui répond. On mappe un nom crédible vers `127.0.0.1` :

- **Interstitiel (rouge)** — pas de certificat (déjà `block`, HTTP nu suffit) :
  ```
  sudo sh -c 'echo "127.0.0.1 apple-id-verify-login.com" >> /etc/hosts'
  mkdir -p /tmp/sf-warn && printf '<!doctype html><title> </title>' > /tmp/sf-warn/index.html
  cd /tmp/sf-warn && sudo python3 -m http.server 80        # port 80 = URL propre dans la carte
  ```
  Naviguer vers `http://apple-id-verify-login.com/` (block 0.90 : combosquat + ML, AUCUNE
  dépendance blocklist ; vérifiable `npm run ui:warning-preview -- "http://apple-id-verify-login.com/"`).
  Sur Firefox l'interstitiel est une page `moz-extension://` plein écran : le domaine n'apparaît
  que dans le champ « ADRESSE BLOQUÉE » — rien à recadrer.
- **Bannière (orange)** — `npm run serve:caution` (HTTPS + mini-CA locale bridée au domaine, car
  sur Firefox le moteur cert pousserait un cert non fiable en rouge ; import de `ca.pem` décrit
  dans l'en-tête du script), puis `https://secure-amazon-update.com:4443/` (caution 0.68 :
  combosquat + lure.port).
- **Nettoyage** : `sudo sed -i '/apple-id-verify-login.com/d' /etc/hosts` + supprimer la CA de test.

Captures store (1280×800, fond `#211a3a`) rangées par navigateur : `screenshots/chrome/` et
`screenshots/firefox/`, 5 chacune (addon, addon_settings, caution, dev_tools, warning). Conversion
d'une prise brute : `convert IN -resize 1280x800 -background '#211a3a' -gravity center -extent
1280x800 OUT`. Réserve connue : le corps des pages « caution » laisse voir le décor de test
(`serve-caution.py`, nom « PhishGuard ») — cosmétique, la bannière domine ; repasser sur une page
servie neutre si polish voulu.

---

## 9. Checklist de publication

État du dépôt privé **0.9.0** (2026-07-14) :

- [x] `npm run check` vert.
- [~] Blocklist : `dist/kanon/kanon.bin` du 2026-07-10 (231 989 clés). OK pour le test privé ;
  **rafraîchir avant le lancement public** (`npm run kanon:alive` puis `FEED_FILE=… build:kanon`).
- [x] Version 0.9.0 dans les deux manifests + `package.json`.
- [x] `npm run build:ext` + zips : `dist/packages/savvyfish-{chrome,firefox}-0.9.0.zip` (3,9 Mo,
  manifest à la racine vérifié).
- [x] Zip des sources : `dist/packages/savvyfish-sources-0.9.0.zip` (15 Mo, rebuild byte-identique
  prouvé — §3).
- [x] Captures 1280×800 : `screenshots/{chrome,firefox}/` (5 chacune).
- [~] `PRIVACY.md` publié sur https://savvyfish.eu/PRIVACY.md (servi inline, pas de download).
  ⚠️ **À RE-TÉLÉVERSER** : révisé le 2026-07-14 (accès hôte ajouté aux deux tableaux de permissions,
  section « Ce que dit la fiche du Chrome Web Store »). La version en ligne est celle du 13.
- [ ] Notes aux relecteurs collées (§7) — à faire dans le formulaire au moment de la soumission.
- [ ] **Chrome à confirmer une fois** : bloquer un site → interstitiel visible (validation du
  retrait de `warning.html` du WAR ; cf. `../platform/README.md`). La capture `chrome/warning.png`
  le montre déjà OK si elle vient d'un `dist/chrome` reconstruit après la modif.

---

## 10. Ce qui reste avant le dépôt public

1. ✅ **Durcissement pré-store FAIT** (2026-07-13, cf. `../platform/README.md`) : garde `http(s):`
   sur les URLs de navigation reçues par message ; `warning.html` retiré des
   `web_accessible_resources` de Chrome. ⚠️ **Ce dernier point n'est pas vérifié en vrai Chrome** :
   bloquer un site une fois → si l'interstitiel est une page blanche, remettre `ui/warning.html`
   et `ui/warning.js` dans `platform/chrome/manifest.json`.
2. **Héberger** `PRIVACY.md` sur https://savvyfish.eu/PRIVACY.md (URL déjà câblée dans les
   descriptions §4 et à saisir dans les DEUX formulaires). ⚠️ Servir le `.md` en **`text/plain`
   ou en HTML** : si le serveur l'envoie en `application/octet-stream`, le navigateur du
   relecteur le TÉLÉCHARGE au lieu de l'afficher — motif de rejet classique. Vérifier d'un
   `curl -I https://savvyfish.eu/PRIVACY.md`.
3. **Captures** (§8).
5. **Fraîcheur de la blocklist** — décision prise pour la v1 : la liste voyage **dans** l'extension
   et se met à jour avec elle, via le store. Le coût réseau marginal est **nul** (le navigateur
   interroge déjà le store tous les jours), ce qui préserve la phrase forte « aucune requête ». Le
   prix à payer est la latence : cadence de publication + file de relecture (quelques heures à
   quelques jours) ⇒ publier toutes les 1 à 2 semaines. Rouvrir la question d'un téléchargement
   séparé (hébergement statique) **seulement** si l'usage réel montre que la liste rate du
   hameçonnage frais qu'un rafraîchissement quotidien aurait attrapé.
