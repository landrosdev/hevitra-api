import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { createObserveModule } from '@nestjs/observe';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { type Env, envSchema } from './config/env.schema.js';
import { HealthModule } from './health/health.module.js';
import { EmbeddingsModule } from './embeddings/embeddings.module.js';
import { SessionsModule } from './sessions/sessions.module.js';

export const { ObserveModule, ObserveInstrument } = createObserveModule();

@Module({
  imports: [
    // Distributed tracing, auto-correlated logs, request/job metrics, error
    // telemetry, alarms, and more — out of the box. Sign up at https://observe.nestjs.com,
    // then run `npx @nestjs/observe link` to write your key pair into .env.
    ObserveModule.forRoot({
      appKey: process.env.OBSERVE_APP_KEY ?? 'YOUR_APP_KEY',
      appSecret: process.env.OBSERVE_APP_SECRET ?? 'YOUR_APP_SECRET',
      serviceId: 'hevitra-api',
    }),
    /* variables d'environnement validées au démarrage (voir config/env.schema.ts) */
    ConfigModule.forRoot({ isGlobal: true, validationSchema: envSchema }),
    /* même DATABASE_URL que les migrations ; le schéma vient des migrations, jamais de synchronize */
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        type: 'postgres',
        url: config.get('DATABASE_URL', { infer: true }),
        synchronize: false,
      }),
    }),
    HealthModule,
    EmbeddingsModule,
    SessionsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
