import { existsSync } from 'node:fs';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { envSchema } from '../config/env.schema.js';
import { LlmModule } from './llm.module.js';
import { LLM_PROVIDER, type LlmProvider } from './llm.types.js';

if (existsSync('.env')) process.loadEnvFile('.env');

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, validationSchema: envSchema }), LlmModule],
})
class ManualLlmModule {}

/* npm run test:llm : test manuel unique contre le fournisseur LLM actif (hors suite automatique) */
const app = await NestFactory.createApplicationContext(ManualLlmModule, { logger: ['error', 'warn'] });

try {
  const llm = app.get<LlmProvider>(LLM_PROVIDER);
  const answer = await llm.generate([
    {
      role: 'system',
      content:
        'Tu réponds uniquement en français, à partir du passage fourni, et tu cites la source avec [1].',
    },
    {
      role: 'user',
      content: [
        '[1] (Page 1)',
        "La photosynthèse est le mécanisme par lequel les plantes vertes fabriquent leur propre matière organique à partir de lumière, d'eau et de dioxyde de carbone. Elle a lieu principalement dans les feuilles, à l'intérieur des chloroplastes.",
        '',
        'Question : Où se déroule principalement la photosynthèse et de quoi la plante a-t-elle besoin ?',
      ].join('\n'),
    },
  ]);
  console.log(`Réponse (${process.env.LLM_PROVIDER || 'openrouter'} / ${process.env.OPENROUTER_MODEL || ''}) :\n${answer}`);
} finally {
  await app.close();
}
