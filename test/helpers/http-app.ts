import { ValidationPipe, type INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { UniformHttpErrorFilter } from '../../src/http/http-error.filter.js';

/* même configuration HTTP que getSharedApp() dans src/main.ts */
export function configureHttpApp(app: INestApplication): void {
  (app as NestExpressApplication).set('trust proxy', 1);
  app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
  app.useGlobalFilters(new UniformHttpErrorFilter());
}
