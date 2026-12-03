import { z } from 'zod';

/* validé au démarrage par ConfigModule : une variable manquante ou invalide empêche l'app de démarrer */
export const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  MAX_QUESTIONS_PER_SESSION: z.coerce.number().int().positive(),
  /* plafond de créations de sessions par IP sur la fenêtre SESSION_CREATE_TTL_MS */
  SESSION_CREATE_LIMIT: z.coerce.number().int().positive().default(5),
  SESSION_CREATE_TTL_MS: z.coerce.number().int().positive().default(15 * 60_000),
  /* nombre de proxys devant l'app (Hugging Face : 1) pour lire l'IP réelle dans X-Forwarded-For */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(1),
});

export type Env = z.infer<typeof envSchema>;
