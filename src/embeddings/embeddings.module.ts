import { Module, type Type } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { CloudflareEmbeddingsProvider } from './cloudflare.provider.js';
import { EmbeddingsService } from './embeddings.service.js';
import { EMBEDDINGS_PROVIDER, type EmbeddingsProvider } from './embeddings.types.js';
import { LocalE5EmbeddingsProvider } from './local-e5.provider.js';

const PROVIDERS: Record<Env['EMBEDDINGS_PROVIDER'], Type<EmbeddingsProvider>> = {
  cloudflare: CloudflareEmbeddingsProvider,
  local: LocalE5EmbeddingsProvider,
};

const PROVIDER_CLASSES = Object.values(PROVIDERS);

@Module({
  imports: [ConfigModule],
  providers: [
    ...PROVIDER_CLASSES,
    {
      provide: EMBEDDINGS_PROVIDER,
      inject: [ConfigService, ...PROVIDER_CLASSES],
      useFactory: (config: ConfigService<Env, true>, ...instances: EmbeddingsProvider[]): EmbeddingsProvider => {
        const name = config.get('EMBEDDINGS_PROVIDER', { infer: true });
        const target = PROVIDERS[name];
        return instances.find((instance) => instance instanceof target)!;
      },
    },
    EmbeddingsService,
  ],
  exports: [EmbeddingsService],
})
export class EmbeddingsModule {}
