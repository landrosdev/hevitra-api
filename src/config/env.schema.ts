import { z } from 'zod';

const optionalNonEmpty = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z.string().min(1).optional(),
);

/* validé au démarrage par ConfigModule : une variable manquante ou invalide empêche l'app de démarrer */
export const envSchema = z
  .object({
    DATABASE_URL: z.string().min(1),
    /* secret du hachage des IP de rate-limit : obligatoire, aucun repli */
    RATE_LIMIT_SECRET: z
      .string({
        error:
          "RATE_LIMIT_SECRET manquant : variable obligatoire (secret du hachage des IP) — génère-le avec : node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"",
      })
      .min(1),
    ALLOWED_ORIGIN: z
      .string()
      .min(1)
      .refine(
        (value) => value !== '*',
        "ALLOWED_ORIGIN ne doit jamais être '*'",
      )
      .default('https://hevitra.vercel.app'),
    MAX_QUESTIONS_PER_SESSION: z.coerce.number().int().positive(),
    /* plafond global quotidien d'appels LLM en base (sous la limite de 50 RPD gratuite OpenRouter) */
    MAX_LLM_CALLS_PER_DAY: z.coerce.number().int().positive().default(40),
    /* limites des PDF envoyés, à ajuster après mesure sur l'hébergeur cible */
    MAX_PDF_MB: z.coerce.number().positive().default(20),
    MAX_PDF_PAGES: z.coerce.number().int().positive().default(15),
    /* score minimal de proximité (1 - distance cosinus) pour retenir les passages (calibré pour bge-m3) */
    RETRIEVAL_MIN_SCORE: z.coerce.number().min(-1).max(1).default(0.4),
    /* fournisseur d'embeddings : cloudflare (bge-m3, défaut) ou local (e5 pour le dev) */
    EMBEDDINGS_PROVIDER: z.enum(['cloudflare', 'local']).default('cloudflare'),
    CLOUDFLARE_ACCOUNT_ID: optionalNonEmpty,
    CLOUDFLARE_API_TOKEN: optionalNonEmpty,
    /* fournisseur LLM actif : seule la clé du fournisseur choisi est exigée au démarrage */
    LLM_PROVIDER: z.enum(['groq', 'openrouter']).default('openrouter'),
    GROQ_API_KEY: optionalNonEmpty,
    GROQ_MODEL: z.string().min(1).default('openai/gpt-oss-120b'),
    OPENROUTER_API_KEY: optionalNonEmpty,
    OPENROUTER_MODEL: z
      .string()
      .min(1)
      .default('nvidia/nemotron-3.5-lightning:free'),
    OPENROUTER_FALLBACK_MODEL: optionalNonEmpty,
    OPENROUTER_SECOND_FALLBACK_MODEL: optionalNonEmpty,
  })
  .superRefine((env, ctx) => {
    if (env.EMBEDDINGS_PROVIDER === 'cloudflare') {
      if (!env.CLOUDFLARE_ACCOUNT_ID) {
        ctx.addIssue({
          code: 'custom',
          path: ['CLOUDFLARE_ACCOUNT_ID'],
          message:
            'CLOUDFLARE_ACCOUNT_ID est obligatoire quand EMBEDDINGS_PROVIDER=cloudflare',
        });
      }
      if (!env.CLOUDFLARE_API_TOKEN) {
        ctx.addIssue({
          code: 'custom',
          path: ['CLOUDFLARE_API_TOKEN'],
          message:
            'CLOUDFLARE_API_TOKEN est obligatoire quand EMBEDDINGS_PROVIDER=cloudflare',
        });
      }
    }
    if (env.LLM_PROVIDER === 'groq' && !env.GROQ_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['GROQ_API_KEY'],
        message: 'GROQ_API_KEY est obligatoire quand LLM_PROVIDER=groq',
      });
    }
    if (env.LLM_PROVIDER === 'openrouter' && !env.OPENROUTER_API_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['OPENROUTER_API_KEY'],
        message:
          'OPENROUTER_API_KEY est obligatoire quand LLM_PROVIDER=openrouter',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;
