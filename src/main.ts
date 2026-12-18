import { existsSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule, ObserveInstrument } from './app.module.js';
import { UniformHttpErrorFilter } from './http/http-error.filter.js';
import { httpLoggerMiddleware } from './http/http-logger.middleware.js';

/* charge .env en local ; en prod les variables viennent de l'environnement */
if (existsSync('.env')) process.loadEnvFile('.env');

let sharedAppPromise: Promise<NestExpressApplication> | undefined;

/* application créée une seule fois par instance puis réutilisée (serverless Vercel/Fluid comme le serveur local) */
export function getSharedApp(): Promise<NestExpressApplication> {
  sharedAppPromise ??= (async () => {
    const app = await NestFactory.create<NestExpressApplication>(AppModule, {
      instrument: ObserveInstrument,
    });

    /* derrière un proxy (1 saut) : req.ip = IP ajoutée par le proxy dans X-Forwarded-For ; sur Vercel, le rate-limit n'utilise que x-vercel-forwarded-for */
    app.set('trust proxy', 1);

    /* log couleur des requêtes HTTP entrantes (comme NestJS par défaut dans un terminal TTY) */
    app.use(httpLoggerMiddleware);

    /* le front Vercel doit pouvoir appeler l'API : jamais '*', barre finale retirée */
    const allowedOrigin = (
      process.env.ALLOWED_ORIGIN || 'https://hevitra.vercel.app'
    ).replace(/\/+$/, '');
    app.enableCors({ origin: allowedOrigin });

    /* validation globale (les DTO Zod restent validés par leurs pipes de route) et format d'erreur uniforme */
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    app.useGlobalFilters(new UniformHttpErrorFilter());

    await app.init();
    return app;
  })();

  /* en cas d'échec d'initialisation, autoriser une nouvelle tentative à l'appel suivant */
  void sharedAppPromise.catch(() => {
    sharedAppPromise = undefined;
  });

  return sharedAppPromise;
}

/* point d'entrée serverless : délègue à l'instance Express partagée ci-dessus */
export async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  try {
    const app = await getSharedApp();
    const expressApp = app.getHttpAdapter().getInstance() as unknown as (
      req: IncomingMessage,
      res: ServerResponse,
      next: () => void,
    ) => void;
    expressApp(req, res, () => undefined);
  } catch {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          statusCode: 500,
          message: 'Erreur interne du serveur',
          code: 'INTERNAL_ERROR',
        }),
      );
    }
  }
}

export default handleRequest;

/* démarrage local classique ; sur Vercel, la fonction api/index.ts prend le relais sans écouter de port */
if (!process.env.VERCEL) {
  void (async () => {
    const app = await getSharedApp();
    await app.listen(process.env.PORT || 7860, '0.0.0.0');
  })();
}
