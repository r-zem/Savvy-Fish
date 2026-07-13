# Suggestions de fonctionnalités (2026-07-12)

Propositions en attente de décision — rien n'est engagé. Contraintes respectées partout :
100 % local, zéro requête externe, moindre privilège (aucune permission nouvelle sauf
mention contraire). Exclut l'existant (Protection, Thème, Langue, gestion allowlist,
barre « Vérifier une adresse ») et les tâches déjà planifiées dans CLAUDE.md
(cert enrichi, pipeline de fraîcheur blocklist, correctifs typosquat…).

## Détection (nouveaux signaux, zéro réseau)

### 1. Signaux DOM corroboratifs — ✅ FAIT (2026-07-13)
`banner.js` tourne déjà sur chaque page (content script existant → aucun privilège
nouveau). Relever des faits purement locaux : `<form>` avec champ mot de passe dont
l'`action` poste vers un **autre registrable** ; `<title>` contenant une marque de
`brands.ts` alors que le domaine est inconnu. Corroboratif, jamais bloquant seul (même
contrat que le cert), activé **seulement quand le verdict est déjà ≥ suspicion** (coût
CPU + FP maîtrisés). Complément naturel du CNN URL pour les sites compromis : lui voit
l'adresse, ça voit la page.
Implémenté : `core/engines/dom-signals.ts` (interprétation pure) + sonde sur demande
dans `banner.js` (`wantDomFacts` → message `phishguard:dom-facts`) ; barème/gardes et
contrat = CLAUDE.md « Signaux DOM corroboratifs », câblage = `platform/README.md`
(« Post-load DOM corroboration »). Validation navigateur = tâche 0.

### 2. Alerte au moment risqué : mot de passe sur page en caution
Si la bannière ambre est affichée et que l'utilisateur met le focus dans un
`input[type=password]`, la bannière se renforce (« vous allez saisir un mot de passe
sur un site suspect »). On n'écoute que l'événement *focus*, jamais les frappes — rien
ne quitte la page. Élève le signal exactement quand l'enjeu est réel, sans augmenter
la fatigue d'alerte globale.

### 3. Moteur déterministe « leurres d'URL » — ✅ FAIT (2026-07-13)
Règles explicables : userinfo `@` dans l'URL (`https://google.com@evil.tld`),
paramètre de query contenant une URL absolue vers un autre registrable (open
redirect), IP littérale/hex, port exotique. Certains traits nourrissent déjà le ML en
features, mais en règles déterministes ils gagnent une *reason* UI lisible
(« l'adresse contient une redirection déguisée ») — plus convaincant qu'un percentile.
Implémenté : `core/engines/url-lure.ts` (barème + contrat = CLAUDE.md « Leurres
d'URL »), reasons/i18n câblées, `LURE=0` au banc.

## Transparence (utile pour le store, Phase 6)

### 4. Sous-vue « Diagnostic » dans le popup
Fraîcheur et taille du `kanon.bin`, modèles chargés, seuils actifs, état fail-open
éventuel. Zéro donnée de navigation. Synergie tâche 3 : une fois l'update périodique
en place, afficher « base de N jours » (avertir au-delà de 30-60 j) rend le pipeline
de fraîcheur visible et crédibilise la politique privacy.

### 5. Journal local des alertes (opt-in)
Les N dernières détections (date, domaine — pas l'URL complète pour minimiser —,
verdict, moteur), `storage.local` plafonné, bouton purge. Sert directement la
calibration en usage réel (tâche 2) : les FP ressentis sur la semaine sont notés sur
place au lieu de reposer sur la mémoire.


## Contrôle utilisateur

### 7. Pause temporaire — ✅ FAIT (2026-07-13)
Plus honnête que pousser vers l'allowlist définitive ou la désinstallation quand
l'extension gêne ponctuellement. Implémenté avec UNE durée : **30 min** (décision
utilisateur, révisée le jour même — initialement 24 h ; constante
`PAUSE_DURATION_MS` dans `platform/shared/pause.ts`, changeable là si on change
d'avis ; pas un réglage, pas un flag — le popup formate la durée depuis la
réponse du background, rien à toucher côté UI). Bouton unique
dans le popup, timestamp d'expiration en storage (pattern allowlist — l'état
mémoire MV3 est perdable), reprise automatique à l'échéance ou anticipée ;
blocklist incluse dans la pause (une pause qui bloque encore n'en est pas une).
Contrat/détails : `platform/README.md` (`phishguard:pause*`).

### 8. Export/import local des réglages + allowlist
Fichier JSON téléchargé/relu par le popup, pour migrer de machine. Volontairement
**pas** `storage.sync` (transite par les serveurs Mozilla/Google — contraire à
l'esprit). Bonus possible : import d'une liste personnelle de domaines de
confiance/blocage, un « feeds-extra » côté utilisateur.

### 9. Raccourci clavier
Clé `commands` du manifest (zéro permission) pour ouvrir le popup ou lancer la
vérification de la page courante — complète la barre « Vérifier une adresse ».



## Priorisation proposée

- Meilleur rapport valeur/coût : **4** (synergie tâche 3),
  **5** (outille la semaine de calibration, tâche 2). (**7** ✅ fait.)
- Plus différenciant sur le fond : **2** — suite événementielle naturelle du **1**
  (✅ fait) : la sonde DOM existe, il reste à l'élever au moment du focus mot de passe.
- (**3** ✅ fait — reasons déterministes enrichies.)
