import { Module, type Type } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { GroqLlmProvider } from './groq.provider.js';
import { LlmQuotaService } from './llm-quota.service.js';
import { LLM_PROVIDER, type LlmProvider } from './llm.types.js';
import { OpenRouterLlmProvider } from './openrouter.provider.js';

/* registre des fournisseurs : basculer entre Groq et OpenRouter se fait via LLM_PROVIDER */
const PROVIDERS: Record<Env['LLM_PROVIDER'], Type<LlmProvider>> = {
  groq: GroqLlmProvider,
  openrouter: OpenRouterLlmProvider,
};

const PROVIDER_CLASSES = Object.values(PROVIDERS);

@Module({
  imports: [ConfigModule],
  providers: [
    LlmQuotaService,
    ...PROVIDER_CLASSES,
    {
      provide: LLM_PROVIDER,
      inject: [ConfigService, ...PROVIDER_CLASSES],
      useFactory: (config: ConfigService<Env, true>, ...instances: LlmProvider[]): LlmProvider => {
        const name = config.get('LLM_PROVIDER', { infer: true });
        const target = PROVIDERS[name];
        return instances.find((instance) => instance instanceof target)!;
      },
    },
  ],
  exports: [LLM_PROVIDER, LlmQuotaService],
})
export class LlmModule {}
