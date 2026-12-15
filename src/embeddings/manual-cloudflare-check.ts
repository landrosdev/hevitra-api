import { existsSync } from 'node:fs';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { envSchema } from '../config/env.schema.js';
import { EmbeddingsModule } from './embeddings.module.js';
import { EMBEDDINGS_PROVIDER, type EmbeddingsProvider } from './embeddings.types.js';

if (existsSync('.env')) process.loadEnvFile('.env');

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, validationSchema: envSchema }), EmbeddingsModule],
})
class ManualEmbeddingsModule {}

/* npm run test:embeddings : test manuel unique contre le fournisseur d'embeddings actif (lot de 20) */
const app = await NestFactory.createApplicationContext(ManualEmbeddingsModule, { logger: ['error', 'warn'] });

try {
  const provider = app.get<EmbeddingsProvider>(EMBEDDINGS_PROVIDER);
  const batch = Array.from(
    { length: 20 },
    (_, i) => `Passage ${i + 1} : La photosynthèse transforme la lumière en énergie chimique dans les chloroplastes.`,
  );
  const start = Date.now();
  const vectors = await provider.embedMany(batch, 'passage');
  const durationMs = Date.now() - start;
  console.log(
    `Fournisseur actif: ${provider.constructor.name} | Lot: ${vectors.length} | Dimension: ${vectors[0]?.length} | Durée lot de 20: ${durationMs} ms`,
  );
} finally {
  await app.close();
}
