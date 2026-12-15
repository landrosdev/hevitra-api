import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import { LlmQuotaService } from './llm-quota.service.js';
import type { LlmMessage } from './llm.types.js';
import {
  DEFAULT_LLM_MAX_TOKENS,
  DEFAULT_LLM_TEMPERATURE,
  OpenAiCompatibleLlmProvider,
} from './openai-compatible.provider.js';

const OPENROUTER_CHAT_COMPLETIONS_URL = 'https://openrouter.ai/api/v1/chat/completions';

@Injectable()
export class OpenRouterLlmProvider extends OpenAiCompatibleLlmProvider {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly fallbackModels: string[];

  constructor(config: ConfigService<Env, true>, @Optional() quota?: LlmQuotaService) {
    super('OpenRouter', OPENROUTER_CHAT_COMPLETIONS_URL, quota);
    this.apiKey = config.get('OPENROUTER_API_KEY', { infer: true }) ?? '';
    this.model = config.get('OPENROUTER_MODEL', { infer: true });
    const candidates = [
      config.get('OPENROUTER_FALLBACK_MODEL', { infer: true }),
      config.get('OPENROUTER_SECOND_FALLBACK_MODEL', { infer: true }),
    ];
    this.fallbackModels = candidates.filter(
      (candidate, index): candidate is string =>
        Boolean(candidate) && candidate !== this.model && candidates.indexOf(candidate) === index,
    );
  }

  protected getApiKey(): string {
    return this.apiKey;
  }

  protected getFallbackModels(): string[] {
    return this.fallbackModels;
  }

  protected buildBody(messages: LlmMessage[], modelOverride?: string): Record<string, unknown> {
    const model = modelOverride ?? this.model;
    const body: Record<string, unknown> = {
      model,
      messages,
      temperature: DEFAULT_LLM_TEMPERATURE,
      max_tokens: DEFAULT_LLM_MAX_TOKENS,
    };
    /* désactive la réflexion sur Nemotron 3 (évite les réponses vides) et l'allège sur Gemma 4 / Muse Ember */
    if (model.includes('nemotron-3')) {
      body.reasoning = { enabled: false };
    } else if (model.includes('gemma-4') || model.includes('muse-ember')) {
      body.reasoning = { effort: 'low', exclude: true };
    }
    return body;
  }
}
