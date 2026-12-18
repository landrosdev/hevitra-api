# Exemples d'appels API — Hevitra

Un exemple `curl.exe` et un exemple PowerShell (`Invoke-RestMethod`) par route, pour appeler l'API Hevitra en local (`http://localhost:7860`) ou en production (`https://hevitra-api.vercel.app`).

## Comment utiliser

- Remplacez `http://localhost:7860` par l'URL de votre instance si nécessaire.
- Remplacez `<SESSION_ID>` par l'UUID retourné par `POST /sessions`.
- Remplacez `<DOCUMENT_ID>` par l'ID d'un document retourné par `GET /documents`.
- Remplacez `rapport.pdf` par le chemin d'un vrai PDF.

## Ce qui a été exécuté

Les routes ci-dessous ont été appelées sur une instance locale de l'API (compilée depuis `src/`, chargeant `.env` elle-même — le fichier n'a pas été lu) et leurs réponses vérifiées :

- `GET /health` → `200 {"status":"ok","uptime":39,"timestamp":"2026-12-18T17:54:30.697Z"}`
- `GET /sessions/current` sans en-tête → `401 SESSION_MISSING`
- `GET /sessions/current` avec un UUID mal formé → `401 SESSION_INVALID`
- `GET /sessions/current` avec un UUID inconnu → `401 SESSION_NOT_FOUND`

Les autres routes nécessitent une session valide (donc un appel à `POST /sessions`, qui écrit en base de données) et n'ont pas été appelées ici pour ne pas modifier la base de production ; leurs exemples sont tirés du contrat d'API (`hevitra-api-CONTEXT.md`, section « Contrat d'API ») et du code. Les tests unitaires couvrent la production de chaque code d'erreur par son cas correspondant.

Voir aussi : `docs/curl-examples.md`, `docs/powershell-examples.md` et le rapport de mission (codes d'erreur, résultats des tests).
