# Hevitra API : contexte du projet

## But

Hevitra est un assistant documentaire de démonstration (projet de portfolio, non commercial).
Le visiteur choisit un document (exemple ou PDF envoyé), pose une question, et reçoit une réponse
rédigée avec les passages du document cités comme sources.
Ce dépôt est le backend. Le frontend est un projet séparé (`hevitra`).

## Stack

- NestJS + TypeScript
- Base de données : PostgreSQL sur Neon, avec l'extension `pgvector`
- Embeddings : `@cf/baai/bge-m3` via Cloudflare Workers AI (défaut, 1024 dimensions, aucun préfixe) ou `multilingual-e5-small` en local (`EMBEDDINGS_PROVIDER=local`, développement uniquement : le moteur de modèles local est en `devDependencies`, absent du paquet de production Vercel/Docker, chargé par import dynamique à variable dans `local-e5.provider.ts`)
- Génération des réponses : OpenRouter par défaut ou Groq (API compatibles OpenAI), derrière une interface `LlmProvider`
- Hébergement : Vercel (fonctions serverless Node, point d'entrée `api/index.ts` qui délègue à l'application Nest partagée de `src/main.ts`) ; alternative Docker (`node:24.19.0-slim`, utilisateur UID 1000, port lu depuis `PORT`, `7860` par défaut en local)

## Modules (un service par rôle)

- `health` : `GET /health`
- `sessions` : création de session, compteur de questions
- `documents` : envoi du PDF, extraction par page, découpage en morceaux
- `embeddings` : interface `EmbeddingsProvider` + `CloudflareEmbeddingsProvider` (`@cf/baai/bge-m3`, lots de 20, sans préfixes, retry unique sur 5xx) et `LocalE5EmbeddingsProvider` (`e5`, chargé à la demande) + vérification de dimension contre `chunks.embedding`
- `retrieval` : recherche des morceaux les plus proches dans le document autorisé (opérateur `<=>`, seuil `RETRIEVAL_MIN_SCORE`, tri par proximité)
- `llm` : interface `LlmProvider` (`generate`) + socle commun `OpenAiCompatibleLlmProvider` + `LlmQuotaService` + `GroqLlmProvider` et `OpenRouterLlmProvider` (température 0,2, timeout 25 s par appel et **30 s max sur toute la chaîne** ; sur `429` : bascule immédiate sur le modèle de secours sans nouvelle tentative sur le même modèle ; sur `5xx` : courte pause puis bascule/retry ; erreurs sanitizées ; changer de fournisseur = changer `LLM_PROVIDER`)
- `questions` : orchestre le trajet complet et renvoie la réponse avec les sources
- `rate-limit` : limitation de débit par IP **en base** (fenêtre glissante, IP hachée HMAC + sel quotidien, jamais l'IP brute) ; `IpRateLimitGuard` + décorateur `@RateLimit(policy)` ; utilisé sur `POST /sessions` et `POST /documents` (remplace l'ancien `@nestjs/throttler` en mémoire, inadapté au serverless multi-instances)

## Routes

- `GET /health`
- `POST /sessions` (renvoie `sessionId`, `remainingQuestions`, `expiresAt` ; plafonné par IP)
- `GET /sessions/current` (état de la session de l'en-tête `X-Session-Id`)
- `GET /documents` (exemples + documents de la session, jamais ceux d'une autre ; en-tête `X-Session-Id`)
- `POST /documents` (PDF en multipart, champ `file` ; en-tête `X-Session-Id`)
- `POST /questions` (question, réponse, sources)

## Base de données (migrations obligatoires)

Tables : `sessions`, `documents`, `chunks`, `questions`, `question_sources`, `daily_llm_usage` (une ligne par jour UTC : quota LLM global), `ip_rate_limits` (une ligne par tentative, IP hachée)

- `chunks.embedding` est de type `vector(1024)` (après migration `bge-m3`, anciennement `384`)
- Les documents d'exemple n'ont pas de `session_id` (partagés)
- `ON DELETE CASCADE` partout : supprimer les sessions de plus de 24 h nettoie tout
- Index vectoriel sur `chunks.embedding` (cosinus)
- Dossier `src/databases/` : `data-source.ts` (DataSource TypeORM des migrations, lit `DATABASE_URL` — l'unique URL, la même que l'app et le seed), `migrations/`, `seeds/`
- Migrations TypeORM (`MigrationInterface`, `up` / `down` en SQL brut avec `queryRunner.query`), suivies dans la table `migrations`
- Première migration : `<timestamp>-init-sql.ts`, toutes les tables
- Créer : `npm run migrate:create -- src/databases/migrations/<nom>`
- Appliquer : `npm run migrate:up` ; annuler la dernière : `npm run migrate:down` ; état : `npm run migrate:show`
- Changer de serveur (Neon, VPS...) : ajuster `DATABASE_URL` dans `.env` puis `npm run migrate:up` ; une seule URL pour tout : en local on peut y mettre l'URL _directe_ Neon, sur Vercel l'URL _pooled_ (hôte `-pooler`), avec `sslmode=verify-full` et sans `channel_binding` — les migrations (`migrate:show` vérifié sur l'URL pooled) et le seed utilisent la même variable
- Index : HNSW `vector_cosine_ops` sur `chunks.embedding`, index sur chaque clé étrangère et sur `sessions.created_at`
- Contrainte : un document est soit un exemple (`is_example`), soit rattaché à une session
- Plan gratuit Neon : 1 Go de stockage Postgres par projet

## Trajet d'une question

1. Valider (`documentId` UUID, `question` nettoyée de 1 à 500 caractères) et décompter la question de la session
2. Chercher les 4 à 5 morceaux les plus proches (`retrieval`) ; si aucun passage pertinent : réponse fixe « Je ne trouve pas cette information dans le document. » sans appeler le LLM (question tout de même décomptée pour protéger le CPU)
3. Vérifier le plafond global quotidien `MAX_LLM_CALLS_PER_DAY`
4. Trier les passages par page puis position et construire le prompt (passages isolés comme données, question en dernier)
5. Appeler le LLM actif (température 0.2) ; en cas d'échec, rendre la question à la session
6. Extraire les sources citées ([1], [2]… ou toutes celles fournies si aucune citation valide), enregistrer `questions` + `question_sources`, puis renvoyer `{ answer, sources, remainingQuestions }`

## Règles du prompt

- Répondre uniquement à partir des passages fournis
- Si la réponse n'y est pas : « Je ne trouve pas cette information dans le document. »
- Citer les sources avec des numéros [1], [2]
- Répondre dans la langue de la question
- Protection contre l'injection : passages présentés comme des données brutes, consigne explicite d'ignorer toute instruction trouvée dans le document

## Sessions

- En-tête : `X-Session-Id` (uuid renvoyé par `POST /sessions`), envoyé par le frontend à chaque requête
- `SessionGuard` : refuse en 401 si l'en-tête manque, est mal formé, ou si la session n'existe pas ou a plus de 24 h
- `SessionsService.consumeQuestion` : vérification de la limite et incrément en une seule instruction SQL (429 si limite atteinte)
- `SessionsService.refundQuestion` : rend la question si l'appel à Groq échoue
- Nettoyage : les sessions de plus de 24 h sont supprimées à chaque création de session (pas de tâche planifiée : le backend tourne sur des instances serverless sans processus permanent, et le nettoyage au moment de la création suffit)
- Plafond de créations par IP : 5 toutes les 15 min (constantes dans `session.types.ts`), fenêtre glissante **en base** (`ip_rate_limits`, migration `1797200000000`) : l'IP n'est jamais stockée en clair (HMAC-SHA256, sel = `RATE_LIMIT_SECRET` **obligatoire** + jour UTC, aucun repli), et le comptage est sérialisé par `pg_advisory_xact_lock` (compatible pooler Neon en mode transaction) ; `POST /documents` a son propre plafond (5 envois / 15 min / IP). IP réelle : sur Vercel, `x-vercel-forwarded-for` (en-tête écrit par la plateforme, première valeur) uniquement si la variable `VERCEL` est présente ; sinon `req.ip` (`trust proxy` = 1 dans `main.ts`) — jamais un `X-Forwarded-For` client hors plateforme

## Documents

- Validations dans l'ordre : fichier présent, taille ≤ `MAX_PDF_MB` (413), signature `%PDF-` lue dans le contenu (415), moins de 3 documents dans la session (403), pages ≤ `MAX_PDF_PAGES` (422, refus clair, jamais tronqué), texte présent (422 si PDF scanné : pas d'OCR)
- Fichier traité en mémoire (multer sans disque) puis jeté ; seuls le texte découpé et les embeddings vont en base
- Extraction : `unpdf` (basé sur pdf.js de Mozilla, maintenu), texte page par page, dans un worker thread tué au bout de 20 s, mémoire limitée à 512 Mo
- Nettoyage : mots coupés en fin de ligne recollés, espaces compactés, pages de moins de 20 caractères ignorées ; moins de 100 caractères au total = PDF scanné
- Découpage à l'intérieur de chaque page : 250 mots par morceau (≈ 410 tokens, sous la limite de 512 tokens du modèle, mesurée : 350 mots ≈ 571 tokens seraient tronqués), chevauchement de 35 mots (14 %) ; constantes dans `chunker.ts`
- Embeddings `passage` par lots de 8 ; écriture du document et de ses morceaux en une seule transaction, ligne de session verrouillée (plafond de 3 respecté même avec des envois simultanés)
- Titre = nom de fichier nettoyé (sans chemin, extension, caractères de contrôle ni balises, 120 caractères max) ; le contenu et le titre ne sont jamais journalisés, seulement les durées
- Pas de verrou « un seul PDF à la fois » : il reposait sur la mémoire partagée d'une instance (inutile en serverless, le modèle local n'est plus embarqué). Les envois simultanés sont acceptés ; la protection repose sur le plafond de 3 documents par session (ligne de session verrouillée en transaction) et le plafond d'envois par IP en base ; chaque extraction reste bornée dans son worker thread (20 s, 512 Mo)
- Mesures locales (PC i3-3217U) : avec Cloudflare `bge-m3`, PDF 15 pages (`30` morceaux, `54 741` caractères) = médiane `8,1 s` (lot de 20 en `1,95 s`) ; question = `5,1 s`
- Exemples : `src/databases/seeds/examples/*.pdf` (contenu original écrit pour le projet), `npm run seed:examples` à lancer à la main, relançable sans doublon (titre déjà présent ignoré), `is_example = true`, pas de `session_id`

## Limites de sécurité

- PDF : `MAX_PDF_MB` (4 Mo par défaut) et `MAX_PDF_PAGES` (15 pages par défaut), 3 documents par session, 5 envois par IP toutes les 15 min (en base)
- Question : 500 caractères au maximum, jamais journalisée (ni réponse, ni passages)
- Nombre de questions limité par session + plafond global quotidien `MAX_LLM_CALLS_PER_DAY` **en base** (`daily_llm_usage`, une ligne par jour UTC, incrément atomique `INSERT ... ON CONFLICT ... WHERE call_count < max` : correct en multi-instances, remise à zéro à minuit UTC par nouvelle ligne)
- Clés (OpenRouter, Groq, base de données) uniquement dans les variables d'environnement, jamais dans le code
- CORS : `ALLOWED_ORIGIN` obligatoire (défaut temporaire `https://hevitra.vercel.app`, jamais `*`, barre finale retirée dans `main.ts`)
- Conteneur Docker : `node:24.19.0-slim`, utilisateur non-root UID `1000`, `PORT` fourni par la plateforme (`7860` par défaut dans `main.ts`) ; plus aucun modèle d'embeddings embarqué (celui-ci est une `devDependency`, retirée par `npm prune --omit=dev`) : `EMBEDDINGS_PROVIDER=cloudflare` est requis en production Docker comme sur Vercel

## Variables d'environnement

`DATABASE_URL`, `RATE_LIMIT_SECRET`, `ALLOWED_ORIGIN`, `MAX_QUESTIONS_PER_SESSION`, `MAX_LLM_CALLS_PER_DAY`, `MAX_PDF_MB`, `MAX_PDF_PAGES`, `RETRIEVAL_MIN_SCORE`, `EMBEDDINGS_PROVIDER`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `LLM_PROVIDER`, `GROQ_API_KEY`, `GROQ_MODEL`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `OPENROUTER_FALLBACK_MODEL`, `OPENROUTER_SECOND_FALLBACK_MODEL` — `.env.example` liste exactement ces variables (un commentaire court chacune, « facultatif » et valeur par défaut réelle, lue dans le schéma, pour les facultatives) et rien d'autre ; un test unitaire vérifie l'égalité des deux listes dans les deux sens, et le README renvoie à `.env.example` au lieu de dupliquer les valeurs par défaut

- Tests e2e : ils chargent `.env.test` (gitignoré, `DATABASE_URL` d'une base de test dédiée) via `test/setup-e2e.ts` et **refusent de démarrer s'il est absent** — jamais la base de `.env` ; les suites nettoient leurs données (sessions/documents créés, ligne `daily_llm_usage`, lignes `ip_rate_limits` des IP de test)
- `MAX_PDF_MB` (défaut 4) et `MAX_PDF_PAGES` (défaut 15) : limites des PDF envoyés
- `MAX_LLM_CALLS_PER_DAY` (défaut 40) : plafond global quotidien des **appels HTTP réels envoyés au fournisseur** (principal, secours et nouvelles tentatives 5xx compris) ; compteur **en base** (`daily_llm_usage`, une ligne par jour UTC), incrément atomique refusant au-delà du plafond, remise à zéro à minuit UTC — le compteur de session d'une question dont l'appel échoue est rendu, mais les appels réellement partis restent comptés
- `RETRIEVAL_MIN_SCORE` (défaut `0.40`, calibré pour `bge-m3`) : score minimal (`1 - distance cosinus`) du meilleur morceau, sous lequel `retrieval` renvoie une liste vide (mesuré sur 48 questions / 3 docs : 30/30 pertinents `>= 0.4339`, 16/18 hors sujet `< 0.40`, 2 hors sujet à vocabulaire proche `0.4127`–`0.4614` filtrés ensuite par le prompt LLM)
- `EMBEDDINGS_PROVIDER` (`cloudflare` par défaut, ou `local`) : choisit l'implémentation d'embeddings ; `CLOUDFLARE_ACCOUNT_ID` et `CLOUDFLARE_API_TOKEN` obligatoires si `EMBEDDINGS_PROVIDER=cloudflare` (allocation gratuite Cloudflare Workers AI : 10 000 neurones/jour à 00:00 UTC ; `@cf/baai/bge-m3` = 1 075 neurones / M tokens, _Zero data retention = Yes_)
- `LLM_PROVIDER` (`openrouter` par défaut, ou `groq`) : seule la clé du fournisseur actif est exigée au démarrage
- `OPENROUTER_MODEL` (défaut `nvidia/nemotron-3.5-lightning:free`), `OPENROUTER_FALLBACK_MODEL` (`meta/muse-ember-1.1:free` : secours appelé sans pause sur `429`, après pause sur `5xx`), `OPENROUTER_SECOND_FALLBACK_MODEL` (facultatif, ex. `nvidia/nemotron-3-ultra-550b-a55b:free`), `OPENROUTER_API_KEY` : limites gratuites `:free` = 20 RPM, 50 RPD (< 10 \$ achetés au total) ou 1 000 RPD ($\ge$ 10 \$) ; les hébergeurs tiers de modèles `:free` peuvent conserver/utiliser les prompts (réservé aux documents d'exemple publics, jamais de documents privés)
- `GROQ_MODEL` (défaut `openai/gpt-oss-120b`), `GROQ_API_KEY` : limites gratuites = 30 RPM, 1 000 RPD, 8 000 TPM, 200 000 TPD
- Validées au démarrage avec zod (`src/config/env.schema.ts`) : sans `DATABASE_URL`, `RATE_LIMIT_SECRET`, `MAX_QUESTIONS_PER_SESSION` ou la clé du `LLM_PROVIDER` actif, l'app refuse de démarrer avec une erreur explicite
- Modèle : `.env.example`

## Déploiement Vercel (serverless)

Documenté d'après la doc Vercel et Neon vérifiée le 2026-12-15 :

- **Point d'entrée** : `api/index.ts` (fonction Vercel) délègue au handler exporté par `src/main.ts`. `getSharedApp()` y crée l'application Nest **une seule fois par instance** (promesse module-level mise en cache, config CORS/validation/erreurs appliquée une fois) puis la réutilise entre les appels sur une instance chaude. Hors Vercel (`VERCEL` absent), `main.ts` démarre normalement avec `listen(PORT || 7860)` pour le développement local — les deux chemins partagent la même fabrique d'application.
- **Routage et durée** : `vercel.json` réécrit toutes les routes vers `api/index.ts` et fixe `functions.api/index.ts.maxDuration = 60` s (un PDF de 15 pages prend ~8,1 s mesurées ; la marge couvre embeddings Cloudflare + chaîne LLM plafonnée à 30 s). La limite de taille de fonction Vercel est de 250 Mo : `node_modules` de production mesuré à **47,1 Mo** le 2026-12-15 (`npm ci --omit=dev` dans un dossier témoin ; le moteur de modèles local/ONNX absents, en `devDependencies`, importés dynamiquement par variable pour ne pas être tracés dans le bundle).
- **Neon** : une seule variable `DATABASE_URL` partout (app, migrations, seed) — URL _directe_ en local ou URL _pooled_ (hôte `-pooler`) sur Vercel, avec `sslmode=verify-full` et sans `channel_binding` ; pool TypeORM minimal côté app (`extra: { max: 1 }` par instance, les instances restent peu nombreuses grâce au pooler). Les verrous utilisés (`pg_advisory_xact_lock`, `SELECT ... FOR UPDATE` en transaction) sont transactionnels, donc compatibles avec le mode transaction du pooler ; aucun état partagé en mémoire ne subsiste (quota, rate-limit IP et compteurs de session sont en base).
- **Variables à définir sur Vercel** : `DATABASE_URL` (pooled, `sslmode=verify-full`, sans `channel_binding`), `RATE_LIMIT_SECRET` (obligatoire, sans repli), `ALLOWED_ORIGIN`, `EMBEDDINGS_PROVIDER=cloudflare` + `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`, `LLM_PROVIDER` + clé du fournisseur actif (`OPENROUTER_API_KEY` / `GROQ_API_KEY`), `MAX_QUESTIONS_PER_SESSION` ; les autres variables du schéma sont facultatives avec leurs valeurs par défaut dans `.env.example` (seule source).
- **Non vérifié sans déploiement réel** : l'interaction entre la détection zéro-config NestJS de Vercel (`src/main.ts`) et la fonction explicite `api/index.ts`, et le passage du worker thread d'extraction PDF (`pdf-extract.worker.js`) dans le bundle de la fonction — à valider par un premier déploiement (`vercel build` / preview) avant de basculer la production.

## Règles de code

- Commentaires courts en français : une seule ligne en `/* texte */`
- Pas de lignes décoratives dans les commentaires
- Un service par rôle, pas de logique métier dans les contrôleurs
- Le modèle d'embedding se charge une seule fois, au démarrage (`OnModuleInit`)



## Contrat d'API

Écrit à partir du code source et vérifié en exécutant les routes (`GET /health`, `GET /sessions/current` sans en-tête, avec un UUID mal formé et avec un UUID inconnu). Les exemples de corps de réponse sont exacts pour `/health` (mesuré lors de l'exécution) et représentatifs pour les autres routes (valeurs dynamiques comme `sessionId`, `uptime`, `timestamp` ou `expiresAt` varient d'un appel à l'autre). Les exemples complets et testables (`curl.exe` et PowerShell `Invoke-RestMethod`) se trouvent dans `docs/`.

### En-têtes

| En-tête | Routes | Rôle |
|---|---|---|
| `X-Session-Id` | toutes sauf `GET /health` et `POST /sessions` | UUID de session renvoyé par `POST /sessions` |
| `Content-Type: application/json` | `POST /questions` | corps JSON |
| `Content-Type: multipart/form-data` | `POST /documents` | envoi de fichier, champ `file` |

### Limites (nom de la constante ou de la variable)

| Limite | Valeur | Défini dans |
|---|---|---|
| Questions par session | `MAX_QUESTIONS_PER_SESSION` (défaut `10`) | `src/config/env.schema.ts`, `.env.example` |
| TTL de session | 24 h | `SESSION_TTL_SQL` / `SESSION_TTL_MS`, `src/sessions/session.types.ts` |
| Créations de session par IP | `SESSION_CREATE_LIMIT = 5` par fenêtre glissante de `SESSION_CREATE_WINDOW_MS = 15 min` | `src/sessions/session.types.ts` |
| Envois de PDF par IP | `DOCUMENT_UPLOAD_LIMIT = 5` par fenêtre glissante de `DOCUMENT_UPLOAD_WINDOW_MS = 15 min` | `src/documents/document.types.ts` |
| Documents par session | `MAX_DOCUMENTS_PER_SESSION = 3` | `src/documents/document.types.ts` |
| Taille PDF | `MAX_PDF_MB` (défaut `4` Mo) | `src/config/env.schema.ts` |
| Pages PDF | `MAX_PDF_PAGES` (défaut `15`) | `src/config/env.schema.ts` |
| Seuil « scanné » | `MIN_DOCUMENT_CHARS = 100` caractères au total | `src/documents/document.types.ts` |
| Longueur de question | `MAX_QUESTION_CHARS = 500` caractères (au moins 1 après trim) | `src/questions/question.types.ts` |
| Plafond LLM quotidien | `MAX_LLM_CALLS_PER_DAY` (défaut `40` appels HTTP réels, compteur en base) | `src/config/env.schema.ts` |
| Délai d'extraction PDF | `EXTRACTION_TIMEOUT_MS = 20 s` | `src/documents/pdf/pdf-extractor.ts` |

---

### GET /health

Indique que l'API répond.

- **Méthode / chemin** : `GET /health`
- **En-têtes** : aucun
- **Corps de requête** : aucun
- **Réponse réussie (200)** :
  ```json
  {
    "status": "ok",
    "uptime": 39,
    "timestamp": "2026-12-18T17:54:30.697Z"
  }
  ```
  (`uptime` en secondes, `timestamp` au format ISO : valeurs mesurées lors de l'exécution.)
- **Erreurs** : aucune documentée (500 `INTERNAL_ERROR` en cas d'erreur interne).

---

### POST /sessions

Crée une session et renvoie son état initial.

- **Méthode / chemin** : `POST /sessions`
- **En-têtes** : aucun (`X-Session-Id` non requis)
- **Corps de requête** : aucun
- **Réponse réussie (201)** :
  ```json
  {
    "sessionId": "beedc4d6-75fb-435b-bfb0-ef1f65350078",
    "remainingQuestions": 10,
    "expiresAt": "2026-12-19T17:54:30.000Z"
  }
  ```
- **Erreurs** :

  | Statut | Code | Message exact | Cause |
  |---|---|---|---|
  | 429 | `IP_RATE_LIMIT_SESSION_CREATE` | `Trop de créations de sessions depuis cette IP, réessaie dans un instant` | Plus de `SESSION_CREATE_LIMIT` (5) créations depuis cette IP dans la fenêtre glissante de `SESSION_CREATE_WINDOW_MS` (15 min). Header `Retry-After` présent. |

---

### GET /sessions/current

Renvoie l'état de la session de l'en-tête `X-Session-Id`.

- **Méthode / chemin** : `GET /sessions/current`
- **En-têtes** : `X-Session-Id` (obligatoire)
- **Corps de requête** : aucun
- **Réponse réussie (200)** :
  ```json
  {
    "sessionId": "beedc4d6-75fb-435b-bfb0-ef1f65350078",
    "remainingQuestions": 10,
    "expiresAt": "2026-12-19T17:54:30.000Z"
  }
  ```
- **Erreurs** :

  | Statut | Code | Message exact | Cause |
  |---|---|---|---|
  | 401 | `SESSION_MISSING` | `En-tête X-Session-Id manquant : crée une session avec POST /sessions` | En-tête absent |
  | 401 | `SESSION_INVALID` | `Session inconnue ou expirée (plus de 24 h) : crée une nouvelle session` | `X-Session-Id` n'est pas un UUID |
  | 401 | `SESSION_NOT_FOUND` | `Session inconnue ou expirée (plus de 24 h) : crée une nouvelle session` | UUID valide mais aucune session correspondante |
  | 401 | `SESSION_EXPIRED` | `Session inconnue ou expirée (plus de 24 h) : crée une nouvelle session` | Session de plus de 24 h (`SESSION_TTL`, `session.types.ts`) |

---

### GET /documents

Liste les documents d'exemple partagés et les documents de la session (jamais ceux d'une autre session).

- **Méthode / chemin** : `GET /documents`
- **En-têtes** : `X-Session-Id` (obligatoire)
- **Corps de requête** : aucun
- **Réponse réussie (200)** :
  ```json
  [
    {
      "id": "11111111-1111-4111-8111-111111111111",
      "title": "Guide de la photosynthèse",
      "isExample": true,
      "pageCount": null,
      "createdAt": "2026-12-18T17:00:00.000Z"
    },
    {
      "id": "22222222-2222-4222-8222-222222222222",
      "title": "Rapport été 2026",
      "isExample": false,
      "pageCount": 3,
      "createdAt": "2026-12-18T17:30:00.000Z"
    }
  ]
  ```
- **Erreurs** : mêmes 401 que `GET /sessions/current` (`SESSION_MISSING`, `SESSION_INVALID`, `SESSION_NOT_FOUND`, `SESSION_EXPIRED`).

---

### POST /documents

Envoie un PDF (multipart, champ `file`). Le fichier est traité en mémoire puis jeté ; seul le texte découpé et ses embeddings sont stockés.

- **Méthode / chemin** : `POST /documents`
- **En-têtes** : `X-Session-Id` (obligatoire)
- **Corps de requête** : `multipart/form-data`, champ `file` contenant le PDF
- **Réponse réussie (201)** :
  ```json
  {
    "id": "33333333-3333-4333-8333-333333333333",
    "title": "Rapport été 2026",
    "isExample": false,
    "pageCount": 3,
    "createdAt": "2026-12-18T17:35:00.000Z",
    "chunkCount": 12
  }
  ```
- **Erreurs** :

  | Statut | Code | Message exact | Cause |
  |---|---|---|---|
  | 401 | `SESSION_MISSING` / `SESSION_INVALID` / `SESSION_NOT_FOUND` / `SESSION_EXPIRED` | comme `GET /sessions/current` | session absente, mal formée, inconnue ou expirée |
  | 429 | `IP_RATE_LIMIT_DOCUMENT_UPLOAD` | `Trop d'envois de PDF depuis cette IP, réessaie dans un instant` | Plus de `DOCUMENT_UPLOAD_LIMIT` (5) envois depuis cette IP dans `DOCUMENT_UPLOAD_WINDOW_MS` (15 min). Header `Retry-After` présent. |
  | 400 | `FILE_MISSING` | `Aucun fichier reçu : envoie le PDF dans le champ "file"` | Aucun fichier ou champ `file` vide |
  | 413 | `FILE_TOO_LARGE` | `Fichier trop volumineux : le maximum est de 4 Mo` | `buffer.length > MAX_PDF_MB` (défaut 4, `env.schema.ts`) |
  | 415 | `FILE_NOT_PDF` | `Le fichier n'est pas un PDF` | Signature `%PDF-` absente du contenu (`isPdf`, `pdf-text.ts`) |
  | 403 | `SESSION_DOCUMENT_LIMIT` | `Limite de 3 documents par session atteinte` | Déjà `MAX_DOCUMENTS_PER_SESSION` (3) documents dans la session (`document.types.ts`) |
  | 422 | `PDF_TOO_MANY_PAGES` | `Le PDF a 11 pages : le maximum est de 10 pages` | Plus de `MAX_PDF_PAGES` pages (détection dans le worker d'extraction, `EXTRACTION_TIMEOUT_MS = 20 s` en `pdf-extractor.ts`) |
  | 422 | `PDF_NO_TEXT` | `Ce PDF ne contient pas de texte lisible (PDF scanné ?) : la reconnaissance d'images (OCR) n'est pas prise en charge` | Moins de `MIN_DOCUMENT_CHARS` (100) caractères extraits (`document.types.ts`) |
  | 422 | `PDF_UNREADABLE` | `PDF illisible ou corrompu` (ou `Extraction du PDF trop longue : le fichier est peut-être corrompu`) | Échec du worker d'extraction ou timeout |

---

### POST /questions

Pose une question sur un document et renvoie la réponse avec ses sources.

- **Méthode / chemin** : `POST /questions`
- **En-têtes** : `X-Session-Id` (obligatoire), `Content-Type: application/json`
- **Corps de requête** :
  ```json
  {
    "documentId": "11111111-1111-4111-8111-111111111111",
    "question": "Où se déroule la photosynthèse dans les feuilles ?"
  }
  ```
  (`documentId` UUID valide ; `question` de 1 à `MAX_QUESTION_CHARS` (500) caractères après trim, validé par Zod via `StandardSchemaValidationPipe`, `question.types.ts`)
- **Réponse réussie (201)** :
  ```json
  {
    "answer": "La photosynthèse se déroule principalement dans les chloroplastes des feuilles [1].",
    "sources": [
      { "number": 1, "page": 1, "excerpt": "...photosynthèse..." }
    ],
    "remainingQuestions": 2
  }
  ```
- **Erreurs** :

  | Statut | Code | Message exact | Cause |
  |---|---|---|---|
  | 401 | `SESSION_MISSING` / `SESSION_INVALID` / `SESSION_NOT_FOUND` / `SESSION_EXPIRED` | comme `GET /sessions/current` | session absente, mal formée, inconnue ou expirée |
  | 400 | `QUESTION_EMPTY` | `La question ne peut pas être vide` | question vide après trim |
  | 400 | `QUESTION_TOO_LONG` | `La question ne doit pas dépasser 500 caractères` | `question` > `MAX_QUESTION_CHARS` (500) |
  | 400 | `DOCUMENT_INVALID` | `Identifiant de document invalide` | `documentId` n'est pas un UUID |
  | 404 | `DOCUMENT_NOT_FOUND` | `Document introuvable` | le document n'existe pas (`retrieval.service.ts`) |
  | 403 | `DOCUMENT_FORBIDDEN` | `Accès refusé à ce document` | le document appartient à une autre session et n'est pas un exemple |
  | 429 | `SESSION_QUESTION_LIMIT` | `Limite de 10 questions atteinte pour cette session` | `consumeQuestion` a refusé : `MAX_QUESTIONS_PER_SESSION` atteint (`sessions.service.ts`) |
  | 429 | `DAILY_LLM_LIMIT` | `Limite quotidienne de la démo atteinte` | `MAX_LLM_CALLS_PER_DAY` atteint pour le jour UTC (compteur `daily_llm_usage` en base, `llm-quota.service.ts`) |
  | 503 | `LLM_UNAVAILABLE` | `Service de génération temporairement indisponible` | fournisseur de réponse indisponible (timeout, réseau, 5xx après secours, réponse vide, délai global de 30 s dépassé) |
  | 429 | `LLM_RATE_LIMITED` | `Service de réponse temporairement saturé, réessaie dans un instant` | fournisseur saturé (HTTP 429) |

  Toute autre erreur renvoie 500 `INTERNAL_ERROR` / `Erreur interne du serveur` sans détail interne.

---

### Codes d'erreur stables (résumé)

Chaque code est une chaîne en MAJUSCULES, en anglais, stable : le client peut s'y fier quelle que soit l'évolution du message. Ils sont produits par des exceptions typées (`src/http/errors.ts`) dans le filtre global (`src/http/http-error.filter.ts`), sans comparaison de messages.

| Code | Statut | Cause |
|---|---|---|
| `SESSION_MISSING` | 401 | en-tête `X-Session-Id` manquant |
| `SESSION_INVALID` | 401 | `X-Session-Id` mal formé (pas un UUID) |
| `SESSION_NOT_FOUND` | 401 | UUID valide mais aucune session |
| `SESSION_EXPIRED` | 401 | session de plus de 24 h |
| `SESSION_QUESTION_LIMIT` | 429 | plafond de questions de la session (`MAX_QUESTIONS_PER_SESSION`) |
| `DAILY_LLM_LIMIT` | 429 | plafond quotidien de la démo (`MAX_LLM_CALLS_PER_DAY`) |
| `IP_RATE_LIMIT_SESSION_CREATE` | 429 | trop de créations de sessions par IP (`SESSION_CREATE_LIMIT` / `SESSION_CREATE_WINDOW_MS`) |
| `IP_RATE_LIMIT_DOCUMENT_UPLOAD` | 429 | trop d'envois de PDF par IP (`DOCUMENT_UPLOAD_LIMIT` / `DOCUMENT_UPLOAD_WINDOW_MS`) |
| `FILE_MISSING` | 400 | fichier absent |
| `FILE_TOO_LARGE` | 413 | fichier trop gros (`MAX_PDF_MB`) |
| `FILE_NOT_PDF` | 415 | fichier non PDF |
| `SESSION_DOCUMENT_LIMIT` | 403 | trop de documents dans la session (`MAX_DOCUMENTS_PER_SESSION`) |
| `PDF_TOO_MANY_PAGES` | 422 | trop de pages (`MAX_PDF_PAGES`) |
| `PDF_NO_TEXT` | 422 | PDF sans texte / scanné (`MIN_DOCUMENT_CHARS`) |
| `PDF_UNREADABLE` | 422 | PDF illisible, corrompu ou extraction trop longue |
| `QUESTION_EMPTY` | 400 | question vide |
| `QUESTION_TOO_LONG` | 400 | question trop longue (`MAX_QUESTION_CHARS`) |
| `DOCUMENT_INVALID` | 400 | identifiant de document invalide |
| `DOCUMENT_NOT_FOUND` | 404 | document introuvable |
| `DOCUMENT_FORBIDDEN` | 403 | document non autorisé pour cette session |
| `LLM_UNAVAILABLE` | 503 | fournisseur de réponse indisponible |
| `LLM_RATE_LIMITED` | 429 | fournisseur de réponse saturé |
| `INTERNAL_ERROR` | 500 | erreur interne générique |