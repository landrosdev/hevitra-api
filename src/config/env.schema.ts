import { z } from 'zod';

/* validé au démarrage par ConfigModule : une variable manquante ou invalide empêche l'app de démarrer */
export const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  MAX_QUESTIONS_PER_SESSION: z.coerce.number().int().positive(),
});

export type Env = z.infer<typeof envSchema>;
