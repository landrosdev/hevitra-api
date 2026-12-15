# Secrets — règle pour les agents

## Interdit

- **Ne jamais lire `.env`** (ni `.env.local`, `.env.production`, etc.) : pas d'ouverture, pas de `cat`/`Get-Content`, pas de copie dans un rapport, un commit ou un log. Le contenu de ces fichiers ne doit jamais apparaître dans la conversation.
- Ne jamais écrire de secret réel dans le code, un test, un message ou un commit.
- Ne jamais journaliser une valeur de variable d'environnement (URL de connexion, clé API, secret…).

## Autorisé

- **Lire et modifier `.env.example`** : c'est le fichier de référence des variables. Pour ajouter une variable, y ajouter sa ligne avec une valeur **vide ou fictive** (`CLOUDFLARE_API_TOKEN=`) et un commentaire court en français décrivant son usage et si elle est obligatoire.
- Vérifier uniquement la **présence** d'une variable sans afficher sa valeur, par exemple en PowerShell : `Select-String -Path .env -Pattern '^MIVAR=.+' -Quiet` (sortie booléenne uniquement).
- Laisser l'application et les tests charger/processus `.env` et les variables d'environnement eux-mêmes (`process.loadEnvFile`, `ConfigModule`) : c'est le programme qui lit, pas l'agent.

## Pourquoi

`.env` contient des secrets réels (connexion Neon, clés des fournisseurs). Les lire expose ces secrets dans la conversation et dans l'historique de session. `.env.example` doit rester synchronisé avec le schéma de validation (`src/config/env.schema.ts`) pour que personne n'ait besoin d'ouvrir `.env` pour savoir quelles variables définir.
