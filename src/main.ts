import { existsSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';

/* charge .env en local ; en prod les variables viennent de l'environnement */
if (existsSync('.env')) process.loadEnvFile('.env');

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  /* le front Vercel doit pouvoir appeler l'API (|| : une valeur vide retombe sur '*') */
  app.enableCors({ origin: process.env.ALLOWED_ORIGIN || '*' });
  await app.listen(process.env.PORT || 7860, '0.0.0.0');
}
bootstrap();
