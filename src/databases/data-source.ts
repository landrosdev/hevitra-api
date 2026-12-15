import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DataSource } from 'typeorm';

/* charge .env en local ; en prod DATABASE_URL vient de l'environnement */
if (existsSync('.env')) process.loadEnvFile('.env');

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL manquante (dans .env ou dans l'environnement)");
}

/* .ts depuis src (CLI), .js depuis dist (app compilée) : évite de charger les .d.ts */
const ext = import.meta.filename.endsWith('.ts') ? 'ts' : 'js';

/* une seule URL pour tout : en local on peut y mettre l'URL directe Neon, sur Vercel l'URL pooled (sslmode=verify-full, sans channel_binding) — mêmes migrations des deux façons dans ce projet */
export default new DataSource({
  type: 'postgres',
  url: process.env.DATABASE_URL,
  migrations: [join(import.meta.dirname, 'migrations', `*.${ext}`)],
  migrationsTableName: 'migrations',
});
