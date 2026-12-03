# Hevitra API : contexte du projet

## But
Hevitra est un assistant documentaire de démonstration (projet de portfolio, non commercial).
Le visiteur choisit un document (exemple ou PDF envoyé), pose une question, et reçoit une réponse
rédigée avec les passages du document cités comme sources.
Ce dépôt est le backend. Le frontend est un projet séparé (`hevitra`).

## Stack
- NestJS + TypeScript
- Base de données : PostgreSQL sur Neon, avec l'extension `pgvector`
- Embeddings : `multilingual-e5-small` exécuté dans le code avec transformers.js (384 dimensions)
- Génération des réponses : Groq (API compatible OpenAI), derrière une interface `LlmProvider`
- Hébergement : Hugging Face Spaces (Docker), port 7860

## Modules (un service par rôle)
- `health` : `GET /health`
- `sessions` : création de session, compteur de questions
- `documents` : envoi du PDF, extraction par page, découpage en morceaux
- `embeddings` : charge le modèle au démarrage, méthode `embed(text, 'query' | 'passage')`
- `retrieval` : recherche des morceaux les plus proches (opérateur `<=>` de pgvector)
- `llm` : interface `LlmProvider` + implémentation Groq (changer de fournisseur = un seul fichier)
- `questions` : orchestre le trajet complet et renvoie la réponse avec les sources

## Routes
- `GET /health`
- `POST /sessions` (renvoie `sessionId`, `remainingQuestions`, `expiresAt` ; plafonné par IP)
- `GET /sessions/current` (état de la session de l'en-tête `X-Session-Id`)
- `GET /documents` (exemples + documents de la session)
- `POST /documents` (PDF)
- `POST /questions` (question, réponse, sources)

## Base de données (migrations obligatoires)
Tables : `sessions`, `documents`, `chunks`, `questions`, `question_sources`.
- `chunks.embedding` est de type `vector(384)`
- Les documents d'exemple n'ont pas de `session_id` (partagés)
- `ON DELETE CASCADE` partout : supprimer les sessions de plus de 24 h nettoie tout
- Index vectoriel sur `chunks.embedding` (cosinus)
- Dossier `src/databases/` : `data-source.ts` (DataSource TypeORM, lit seulement `DATABASE_URL`), `migrations/`, `seeds/`
- Migrations TypeORM (`MigrationInterface`, `up` / `down` en SQL brut avec `queryRunner.query`), suivies dans la table `migrations`
- Première migration : `<timestamp>-init-sql.ts`, toutes les tables
- Créer : `npm run migrate:create -- src/databases/migrations/<nom>`
- Appliquer : `npm run migrate:up` ; annuler la dernière : `npm run migrate:down` ; état : `npm run migrate:show`
- Changer de serveur (Neon, VPS...) : modifier `DATABASE_URL` dans `.env` puis `npm run migrate:up`
- Index : HNSW `vector_cosine_ops` sur `chunks.embedding`, index sur chaque clé étrangère et sur `sessions.created_at`
- Contrainte : un document est soit un exemple (`is_example`), soit rattaché à une session
- Plan gratuit Neon : 1 Go de stockage Postgres par projet

## Trajet d'une question
1. Vérifier la limite de questions de la session
2. `embed(question, 'query')`
3. Chercher les 4 à 5 morceaux les plus proches dans le document choisi
4. Construire le prompt : consignes, morceaux numérotés, question
5. Appeler Groq (température 0.2)
6. Enregistrer question, réponse et sources, puis répondre

## Règles du prompt
- Répondre uniquement à partir des passages fournis
- Si la réponse n'y est pas : « Je ne trouve pas cette information dans le document. »
- Citer les sources avec des numéros [1], [2]
- Répondre dans la langue de la question

## Sessions
- En-tête : `X-Session-Id` (uuid renvoyé par `POST /sessions`), envoyé par le frontend à chaque requête
- `SessionGuard` : refuse en 401 si l'en-tête manque, est mal formé, ou si la session n'existe pas ou a plus de 24 h
- `SessionsService.consumeQuestion` : vérification de la limite et incrément en une seule instruction SQL (429 si limite atteinte)
- `SessionsService.refundQuestion` : rend la question si l'appel à Groq échoue
- Nettoyage : les sessions de plus de 24 h sont supprimées à chaque création de session (pas de tâche planifiée : le Space gratuit s'endort après 48 h sans visite)
- Plafond de créations par IP (`@nestjs/throttler`, en mémoire, une seule instance) ; l'IP vient de `X-Forwarded-For` via `trust proxy`

## Limites de sécurité
- PDF : 10 pages et quelques Mo au maximum
- Question : 500 caractères au maximum
- Nombre de questions limité par session
- Clés (Groq, base de données) uniquement dans les variables d'environnement, jamais dans le code
- CORS : n'autoriser que le domaine du frontend

## Variables d'environnement
`DATABASE_URL`, `GROQ_API_KEY`, `ALLOWED_ORIGIN`, `MAX_QUESTIONS_PER_SESSION`
- Validées au démarrage avec zod (`src/config/env.schema.ts`) : sans `MAX_QUESTIONS_PER_SESSION`, l'app refuse de démarrer
- Facultatives : `SESSION_CREATE_LIMIT` (5), `SESSION_CREATE_TTL_MS` (15 min), `TRUST_PROXY_HOPS` (1)
- Modèle : `.env.example`

## Règles de code
- Commentaires courts en français : une seule ligne en `/* texte */`
- Pas de lignes décoratives dans les commentaires
- Un service par rôle, pas de logique métier dans les contrôleurs
- Le modèle d'embedding se charge une seule fois, au démarrage (`OnModuleInit`)
