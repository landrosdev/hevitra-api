# Hevitra API

Backend NestJS de l'assistant documentaire **Hevitra** (RAG sur documents PDF avec `pgvector`, embeddings Cloudflare `bge-m3` par défaut et génération via OpenRouter / Groq), déployable en fonctions serverless sur Vercel.

## Déploiement Vercel (serverless)

- **Point d'entrée :** `api/index.ts` délègue à l'application Nest créée une seule fois par instance dans `src/main.ts` (`getSharedApp()`, réutilisée entre les appels) ; `vercel.json` réécrit toutes les routes vers cette fonction et fixe `maxDuration` à 60 s (un PDF de 15 pages prend ~8 s mesurées).
- **Bundle :** le moteur de modèles local (`@huggingface/transformers`) est une dépendance de développement, absente du paquet de production — `node_modules` de production mesuré à ~47 Mo (`npm ci --omit=dev`), très sous la limite Vercel de 250 Mo.
- **Neon :** une seule variable `DATABASE_URL` pour l'application, les migrations et le seed — en local, l'URL **directe** Neon ; sur Vercel, l'URL **pooled** (`-pooler`) ; dans les deux cas `sslmode=verify-full` et sans `channel_binding`.
- **État partagé :** quota LLM quotidien et limitation de débit par IP sont **en base** (une ligne par jour UTC / fenêtre glissante avec IP hachée), car les instances serverless ne partagent pas leur mémoire.

## Déploiement Docker (Cloud Run, VPS…)

- **Image :** basée sur `node:24.19.0-slim`, exécutée avec l'utilisateur non-root UID `1000` (`user`).
- **Port :** l'application écoute sur `process.env.PORT || 7860` (`0.0.0.0`) ; aucune valeur fixe de `PORT` n'est imposée dans le `Dockerfile`.
- **Embeddings :** aucun modèle local embarqué (dépendance de développement) : `EMBEDDINGS_PROVIDER=cloudflare` avec `CLOUDFLARE_ACCOUNT_ID` et `CLOUDFLARE_API_TOKEN` est requis en production.

## Variables d'environnement et secrets

Ne jamais mettre les clés dans l'image ni dans le dépôt Git ; les configurer dans les secrets / variables de la plateforme d'hébergement :

- **Secrets :**
  - `DATABASE_URL` : URL PostgreSQL Neon avec `pgvector` (directe en local, pooled sur Vercel ; `sslmode=verify-full`, sans `channel_binding`)
  - `RATE_LIMIT_SECRET` : secret du hachage des IP (limitation de débit) — **obligatoire**, généré par :

    ```bash
    node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
    ```

  - `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` : embeddings `bge-m3` (défaut)
  - `OPENROUTER_API_KEY` (si `LLM_PROVIDER=openrouter`, défaut) ou `GROQ_API_KEY` (si `LLM_PROVIDER=groq`)
- **Toutes les variables** du schéma (`src/config/env.schema.ts` : obligatoires, facultatives et leurs valeurs par défaut) sont listées dans [`.env.example`](.env.example) — seule source à jour, ne pas recopier leurs valeurs ici.

  Le plafond `MAX_LLM_CALLS_PER_DAY` est un compteur **en base** (une ligne par jour UTC, atomique, remise à zéro à minuit UTC).

## Migrations et documents d'exemple (à lancer depuis ta machine)

Les migrations et l'insertion des documents d'exemple **ne sont pas exécutées au démarrage du conteneur**. Lance-les depuis ton poste avec le `DATABASE_URL` de `.env` (URL directe en local ; l'URL pooled fonctionne aussi pour ces commandes) :

```bash
npm run migrate:up
npm run seed:examples
```

## Développement et tests locaux

```bash
npm install
npm run lint
npm run build
npm test
npm run test:e2e
```

Les tests e2e ne tournent **jamais** sur la base de `.env` : ils chargent `.env.test` (gitignoré) et refusent de démarrer s'il est absent. Crée ce fichier avec l'URL d'une base de test dédiée (branche Neon séparée, par exemple), applique-lui les migrations, puis lance les e2e :

```bash
# .env.test (ne jamais committer)
DATABASE_URL=postgresql://user:password@ep-test.region.aws.neon.tech/testdb?sslmode=verify-full
```

```powershell
# appliquer les migrations à la base de test sans afficher l'URL (PowerShell, depuis la racine du projet)
Get-Content .env.test | Where-Object { $_ -match '^DATABASE_URL=' } | ForEach-Object { $env:DATABASE_URL = $_.Substring(14) }
npm run migrate:up
npm run test:e2e
```

Chaque suite nettoie ses données en fin de run : sessions et documents créés supprimés, ligne `daily_llm_usage` du quota et lignes `ip_rate_limits` des IP de test supprimées.
