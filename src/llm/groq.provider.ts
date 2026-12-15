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

const GROQ_CHAT_COMPLETIONS_URL = 'https://api.groq.com/openai/v1/chat/completions';

@Injectable()
export class GroqLlmProvider extends OpenAiCompatibleLlmProvider {
  private readonly apiKey: string;
  private readonly model: string;

  constructor(config: ConfigService<Env, true>, @Optional() quota?: LlmQuotaService) {
    super('Groq', GROQ_CHAT_COMPLETIONS_URL, quota);
    this.apiKey = config.get('GROQ_API_KEY', { infer: true }) ?? '';
    this.model = config.get('GROQ_MODEL', { infer: true });
  }

  protected getApiKey(): string {
    return this.apiKey;
  }

  protected buildBody(messages: LlmMessage[]): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: this.model,
      messages,
      temperature: DEFAULT_LLM_TEMPERATURE,
      max_completion_tokens: DEFAULT_LLM_MAX_TOKENS,
    };
    /* limite la réflexion interne sur gpt-oss pour préserver le quota TPM gratuit */
    if (this.model.startsWith('openai/gpt-oss')) {
      body.reasoning_effort = 'low';
    }
    return body;
  }
}
