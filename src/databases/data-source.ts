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

/* seule source de la connexion : changer de base = changer DATABASE_URL */
export default new DataSource({
  type: 'postgres',
  url: process.env.DATABASE_URL,
  migrations: [join(import.meta.dirname, 'migrations', `*.${ext}`)],
  migrationsTableName: 'migrations',
});
