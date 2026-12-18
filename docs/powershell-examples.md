# Exemples PowerShell Invoke-RestMethod (toutes les routes)

Base URL : `$baseUrl = 'http://localhost:7860'` (local) ou `'https://hevitra-api.vercel.app'` (production).

```powershell
$baseUrl = 'http://localhost:7860'
$sessionId = '<SESSION_ID>'   # UUID retourné par POST /sessions
$documentId = '<DOCUMENT_ID>' # ID retourné par GET /documents
```

`Invoke-RestMethod` convertit automatiquement le JSON en objet ; `-ConvertToDepth` / `ConvertTo-Json` sert à l'affichage.

## 1. GET /health — l'API répond-elle ?

```powershell
Invoke-RestMethod -Method Get -Uri "$baseUrl/health"
```

Réponse réussie (200) :

```powershell
status  uptime timestamp
------  ------ ---------
ok         39 2026-12-18T17:54:30.697Z
```

## 2. POST /sessions — créer une session

```powershell
$session = Invoke-RestMethod -Method Post -Uri "$baseUrl/sessions"
$session | ConvertTo-Json
$sessionId = $session.sessionId
```

Réponse réussie (201) :

```powershell
{
  "sessionId": "beedc4d6-75fb-435b-bfb0-ef1f65350078",
  "remainingQuestions": 10,
  "expiresAt": "2026-12-19T17:54:30.000Z"
}
```

Erreur : plafond par IP → `429 {"statusCode":429,"message":"Trop de créations de sessions depuis cette IP, réessaie dans un instant","code":"IP_RATE_LIMIT_SESSION_CREATE"}` avec header `Retry-After`.

## 3. GET /sessions/current — état de la session

```powershell
$headers = @{ 'X-Session-Id' = $sessionId }
Invoke-RestMethod -Method Get -Uri "$baseUrl/sessions/current" -Headers $headers | ConvertTo-Json
```

Réponse réussie (200) :

```powershell
{
  "sessionId": "<SESSION_ID>",
  "remainingQuestions": 10,
  "expiresAt": "2026-12-19T17:54:30.000Z"
}
```

Erreurs (401) :

```powershell
# en-tête manquant
Invoke-RestMethod -Method Get -Uri "$baseUrl/sessions/current"
# → 401 SESSION_MISSING : "En-tête X-Session-Id manquant : crée une session avec POST /sessions"

# UUID mal formé
Invoke-RestMethod -Method Get -Uri "$baseUrl/sessions/current" -Headers @{ 'X-Session-Id' = 'pas-un-uuid' }
# → 401 SESSION_INVALID

# UUID inconnu
Invoke-RestMethod -Method Get -Uri "$baseUrl/sessions/current" -Headers @{ 'X-Session-Id' = '00000000-0000-4000-8000-000000000000' }
# → 401 SESSION_NOT_FOUND
```

## 4. GET /documents — documents de la session

```powershell
$headers = @{ 'X-Session-Id' = $sessionId }
Invoke-RestMethod -Method Get -Uri "$baseUrl/documents" -Headers $headers | ConvertTo-Json
```

Réponse réussie (200) :

```powershell
@(
  @{ id="11111111-1111-4111-8111-111111111111"; title="Guide de la photosynthèse"; isExample=$true; pageCount=$null; createdAt="2026-12-18T17:00:00.000Z" },
  @{ id="22222222-2222-4222-8222-222222222222"; title="Rapport été 2026"; isExample=$false; pageCount=3; createdAt="2026-12-18T17:30:00.000Z" }
)
```

## 5. POST /documents — envoyer un PDF

```powershell
$headers = @{ 'X-Session-Id' = $sessionId }
$response = Invoke-RestMethod -Method Post -Uri "$baseUrl/documents" -Headers $headers -Form @{ file = Get-Item .\rapport.pdf }
$response | ConvertTo-Json
```

Réponse réussie (201) :

```powershell
{
  "id": "33333333-3333-4333-8333-333333333333",
  "title": "Rapport été 2026",
  "isExample": false,
  "pageCount": 3,
  "createdAt": "2026-12-18T17:35:00.000Z",
  "chunkCount": 12
}
```

Erreurs fréquentes :

| Cause | Réponse |
|---|---|
| Aucun fichier | `400 FILE_MISSING` : `Aucun fichier reçu : envoie le PDF dans le champ "file"` |
| Trop gros | `413 FILE_TOO_LARGE` : `Fichier trop volumineux : le maximum est de 4 Mo` |
| Pas un PDF | `415 FILE_NOT_PDF` : `Le fichier n'est pas un PDF` |
| > 3 documents | `403 SESSION_DOCUMENT_LIMIT` : `Limite de 3 documents par session atteinte` |
| > 15 pages | `422 PDF_TOO_MANY_PAGES` : `Le PDF a N pages : le maximum est de N pages` |
| Sans texte (scanné) | `422 PDF_NO_TEXT` : `Ce PDF ne contient pas de texte lisible …` |
| Plafond IP envois | `429 IP_RATE_LIMIT_DOCUMENT_UPLOAD` : `Trop d'envois de PDF depuis cette IP, réessaie dans un instant` |

## 6. POST /questions — poser une question

```powershell
$headers = @{ 'X-Session-Id' = $sessionId; 'Content-Type' = 'application/json' }
$body = @{ documentId = $documentId; question = 'Où se déroule la photosynthèse dans les feuilles ?' } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "$baseUrl/questions" -Headers $headers -Body $body | ConvertTo-Json
```

Réponse réussie (201) :

```powershell
{
  "answer": "La photosynthèse se déroule principalement dans les chloroplastes des feuilles [1].",
  "sources": @{ number=1; page=1; excerpt="…photosynthèse…" },
  "remainingQuestions": 2
}
```

Erreurs fréquentes :

| Cause | Réponse |
|---|---|
| Question vide | `400 QUESTION_EMPTY` : `La question ne peut pas être vide` |
| > 500 caractères | `400 QUESTION_TOO_LONG` : `La question ne doit pas dépasser 500 caractères` |
| documentId invalide | `400 DOCUMENT_INVALID` : `Identifiant de document invalide` |
| Document inconnu | `404 DOCUMENT_NOT_FOUND` : `Document introuvable` |
| Document d'une autre session | `403 DOCUMENT_FORBIDDEN` : `Accès refusé à ce document` |
| Plus de questions | `429 SESSION_QUESTION_LIMIT` : `Limite de 10 questions atteinte pour cette session` |
| Plafond quotidien LLM | `429 DAILY_LLM_LIMIT` : `Limite quotidienne de la démo atteinte` |
| Fournisseur indisponible | `503 LLM_UNAVAILABLE` : `Service de génération temporairement indisponible` |
| Fournisseur saturé | `429 LLM_RATE_LIMITED` : `Service de réponse temporairement saturé, réessaie dans un instant` |

Toute erreur non listée renvoie `500 {"statusCode":500,"message":"Erreur interne du serveur","code":"INTERNAL_ERROR"}`.
