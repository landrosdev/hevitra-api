# Hevitra API : contexte du projet

## But

Hevitra est un assistant documentaire de démonstration (projet de portfolio, non commercial).
Le visiteur choisit un document (exemple ou PDF envoyé), pose une question, et reçoit une réponse
rédigée avec les passages du document cités comme sources.
Ce dépôt est le backend. Le frontend est un projet séparé (`hevitra`).

## Stack

- NestJS + TypeScript
- Base de données : PostgreSQL sur Neon, avec l'extension `pgvector`
- Embeddings : `@cf/baai/bge-m3` via Cloudflare Workers AI (défaut, 1024 dimensions, aucun préfixe) ou `multilingual-e5-small` en local (`EMBEDDINGS_PROVIDER=local`, développement uniquement : `@huggingface/transformers` est en `devDependencies`, absent du paquet de production Vercel/Docker, chargé par import dynamique à variable dans `local-e5.provider.ts`)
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
- Nettoyage : les sessions de plus de 24 h sont supprimées à chaque création de session (pas de tâche planifiée : le Space gratuit s'endort après 48 h sans visite)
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

- PDF : `MAX_PDF_MB` (20 Mo par défaut) et `MAX_PDF_PAGES` (15 pages par défaut), 3 documents par session, 5 envois par IP toutes les 15 min (en base)
- Question : 500 caractères au maximum, jamais journalisée (ni réponse, ni passages)
- Nombre de questions limité par session + plafond global quotidien `MAX_LLM_CALLS_PER_DAY` **en base** (`daily_llm_usage`, une ligne par jour UTC, incrément atomique `INSERT ... ON CONFLICT ... WHERE call_count < max` : correct en multi-instances, remise à zéro à minuit UTC par nouvelle ligne)
- Clés (OpenRouter, Groq, base de données) uniquement dans les variables d'environnement, jamais dans le code
- CORS : `ALLOWED_ORIGIN` obligatoire (défaut temporaire `https://hevitra.vercel.app`, jamais `*`, barre finale retirée dans `main.ts`)
- Conteneur Docker : `node:24.19.0-slim`, utilisateur non-root UID `1000`, `PORT` fourni par la plateforme (`7860` par défaut dans `main.ts`) ; plus aucun modèle d'embeddings embarqué (celui-ci est une `devDependency`, retirée par `npm prune --omit=dev`) : `EMBEDDINGS_PROVIDER=cloudflare` est requis en production Docker comme sur Vercel

## Variables d'environnement

`DATABASE_URL`, `RATE_LIMIT_SECRET`, `ALLOWED_ORIGIN`, `MAX_QUESTIONS_PER_SESSION`, `MAX_LLM_CALLS_PER_DAY`, `MAX_PDF_MB`, `MAX_PDF_PAGES`, `RETRIEVAL_MIN_SCORE`, `EMBEDDINGS_PROVIDER`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `LLM_PROVIDER`, `GROQ_API_KEY`, `GROQ_MODEL`, `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `OPENROUTER_FALLBACK_MODEL`, `OPENROUTER_SECOND_FALLBACK_MODEL` — `.env.example` liste exactement ces variables (un commentaire court chacune, « facultatif » et valeur par défaut réelle, lue dans le schéma, pour les facultatives) et rien d'autre ; un test unitaire vérifie l'égalité des deux listes dans les deux sens, et le README renvoie à `.env.example` au lieu de dupliquer les valeurs par défaut

- Tests e2e : ils chargent `.env.test` (gitignoré, `DATABASE_URL` d'une base de test dédiée) via `test/setup-e2e.ts` et **refusent de démarrer s'il est absent** — jamais la base de `.env` ; les suites nettoient leurs données (sessions/documents créés, ligne `daily_llm_usage`, lignes `ip_rate_limits` des IP de test)
- `MAX_PDF_MB` (défaut 20) et `MAX_PDF_PAGES` (défaut 15) : limites des PDF envoyés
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
- **Routage et durée** : `vercel.json` réécrit toutes les routes vers `api/index.ts` et fixe `functions.api/index.ts.maxDuration = 60` s (un PDF de 15 pages prend ~8,1 s mesurées ; la marge couvre embeddings Cloudflare + chaîne LLM plafonnée à 30 s). La limite de taille de fonction Vercel est de 250 Mo : `node_modules` de production mesuré à **47,1 Mo** le 2026-12-15 (`npm ci --omit=dev` dans un dossier témoin ; `@huggingface/transformers`/`onnxruntime` absents, en `devDependencies`, importés dynamiquement par variable pour ne pas être tracés dans le bundle).
- **Neon** : une seule variable `DATABASE_URL` partout (app, migrations, seed) — URL _directe_ en local ou URL _pooled_ (hôte `-pooler`) sur Vercel, avec `sslmode=verify-full` et sans `channel_binding` ; pool TypeORM minimal côté app (`extra: { max: 1 }` par instance, les instances restent peu nombreuses grâce au pooler). Les verrous utilisés (`pg_advisory_xact_lock`, `SELECT ... FOR UPDATE` en transaction) sont transactionnels, donc compatibles avec le mode transaction du pooler ; aucun état partagé en mémoire ne subsiste (quota, rate-limit IP et compteurs de session sont en base).
- **Variables à définir sur Vercel** : `DATABASE_URL` (pooled, `sslmode=verify-full`, sans `channel_binding`), `RATE_LIMIT_SECRET` (obligatoire, sans repli), `ALLOWED_ORIGIN`, `EMBEDDINGS_PROVIDER=cloudflare` + `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`, `LLM_PROVIDER` + clé du fournisseur actif (`OPENROUTER_API_KEY` / `GROQ_API_KEY`), `MAX_QUESTIONS_PER_SESSION` ; les autres variables du schéma sont facultatives avec leurs valeurs par défaut dans `.env.example` (seule source).
- **Non vérifié sans déploiement réel** : l'interaction entre la détection zéro-config NestJS de Vercel (`src/main.ts`) et la fonction explicite `api/index.ts`, et le passage du worker thread d'extraction PDF (`pdf-extract.worker.js`) dans le bundle de la fonction — à valider par un premier déploiement (`vercel build` / preview) avant de basculer la production.

## Règles de code

- Commentaires courts en français : une seule ligne en `/* texte */`
- Pas de lignes décoratives dans les commentaires
- Un service par rôle, pas de logique métier dans les contrôleurs
- Le modèle d'embedding se charge une seule fois, au démarrage (`OnModuleInit`)
