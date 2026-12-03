import { existsSync } from 'node:fs';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import type { Env } from './config/env.schema.js';

/* charge .env en local ; en prod les variables viennent de l'environnement */
if (existsSync('.env')) process.loadEnvFile('.env');

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const config = app.get<ConfigService<Env, true>>(ConfigService);

  /* derrière le proxy de Hugging Face : req.ip = IP réelle ajoutée par le proxy dans X-Forwarded-For */
  app.set('trust proxy', config.get('TRUST_PROXY_HOPS', { infer: true }));

  /* le front Vercel doit pouvoir appeler l'API (|| : une valeur vide retombe sur '*') */
  app.enableCors({ origin: process.env.ALLOWED_ORIGIN || '*' });
  await app.listen(process.env.PORT || 7860, '0.0.0.0');
}
bootstrap();
