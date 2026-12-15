import { existsSync } from 'node:fs';

/* les e2e ne tournent jamais sur la base de .env : uniquement sur celle de .env.test (fichier gitignoré, créé par l'utilisateur) */
if (!existsSync('.env.test')) {
  throw new Error(
    ".env.test absent : crée ce fichier (gitignoré) avec le DATABASE_URL d'une base de test dédiée, puis lance les migrations dessus (voir README) — les tests e2e refusent de démarrer sans lui",
  );
}

process.loadEnvFile('.env.test');

if (!process.env.DATABASE_URL) {
  throw new Error(
    ".env.test ne définit pas DATABASE_URL : ajoute l'URL d'une base de test dédiée (voir README)",
  );
}

/* secret de hachage IP propre à ce processus si .env.test n'en définit pas : les fenêtres de rate-limit en base ne fuient pas d'un run à l'autre */
process.env.RATE_LIMIT_SECRET ||= `e2e-${Date.now()}-${Math.random()}`;

/* si les identifiants Cloudflare sont absents, les suites e2e peuvent utiliser local ou un placeholder */
const embeddingsProvider = process.env.EMBEDDINGS_PROVIDER || 'cloudflare';
if (
  embeddingsProvider === 'cloudflare' &&
  (!process.env.CLOUDFLARE_ACCOUNT_ID || !process.env.CLOUDFLARE_API_TOKEN)
) {
  process.env.CLOUDFLARE_ACCOUNT_ID ||= 'cf-test-account';
  process.env.CLOUDFLARE_API_TOKEN ||= 'cf-test-token';
}

/* clé factice pour les suites e2e qui n'appellent pas le fournisseur LLM */
const provider = process.env.LLM_PROVIDER || 'openrouter';
if (provider === 'openrouter') {
  process.env.OPENROUTER_API_KEY ||= 'sk-or-test-placeholder';
} else {
  process.env.GROQ_API_KEY ||= 'gsk_test_placeholder';
}
