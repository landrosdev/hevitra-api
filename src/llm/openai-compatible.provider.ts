import { HttpException, HttpStatus, Logger, ServiceUnavailableException } from '@nestjs/common';
import type { LlmQuotaService } from './llm-quota.service.js';
import type { LlmMessage, LlmProvider } from './llm.types.js';

export const DEFAULT_LLM_TIMEOUT_MS = 25_000;
export const DEFAULT_LLM_TOTAL_TIMEOUT_MS = 30_000;
export const DEFAULT_LLM_RETRY_DELAY_MS = 1_000;
export const DEFAULT_LLM_TEMPERATURE = 0.2;
export const DEFAULT_LLM_MAX_TOKENS = 1_024;
const MAX_LOG_MESSAGE_LEN = 160;
const MAX_LOG_PROVIDER_LEN = 60;

interface ChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
}

interface ProviderErrorPayload {
  error?: {
    message?: unknown;
    metadata?: {
      provider_name?: unknown;
    };
  };
}

class RetryableLlmError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
  ) {
    super(`Erreur temporaire du fournisseur LLM (${status})`);
  }
}

/* logique commune aux API compatibles OpenAI : plafond global de durée, 429 -> secours immédiat, 5xx -> pause puis secours/retry */
export abstract class OpenAiCompatibleLlmProvider implements LlmProvider {
  protected readonly logger: Logger;
  protected timeoutMs = DEFAULT_LLM_TIMEOUT_MS;
  protected totalTimeoutMs = DEFAULT_LLM_TOTAL_TIMEOUT_MS;
  protected retryDelayMs = DEFAULT_LLM_RETRY_DELAY_MS;

  constructor(
    private readonly providerLabel: string,
    private readonly endpointUrl: string,
    private readonly quota?: LlmQuotaService,
  ) {
    this.logger = new Logger(`${providerLabel}LlmProvider`);
  }

  protected abstract getApiKey(): string;
  protected abstract buildBody(messages: LlmMessage[], modelOverride?: string): Record<string, unknown>;

  protected getFallbackModels(): string[] {
    return [];
  }

  async generate(messages: LlmMessage[]): Promise<string> {
    const deadline = Date.now() + this.totalTimeoutMs;

    try {
      return await this.requestOnce(messages, deadline);
    } catch (error) {
      if (!(error instanceof RetryableLlmError)) {
        throw error;
      }

      const fallbacks = this.getFallbackModels();
      if (fallbacks.length === 0) {
        return await this.handleNoFallbackFailure(messages, error, deadline);
      }

      let lastError = error;
      for (const fallbackModel of fallbacks) {
        this.logger.warn(
          `Basculement ${this.providerLabel} vers secours après statut ${lastError.status}${lastError.detail}`,
        );
        /* pas de pause sur 429 : bascule immédiate ; courte pause réservée aux erreurs serveur 5xx */
        if (lastError.status >= 500) {
          await this.sleepWithinDeadline(this.retryDelayMs, deadline);
        }
        try {
          return await this.requestOnce(messages, deadline, fallbackModel);
        } catch (fallbackError) {
          if (!(fallbackError instanceof RetryableLlmError)) {
            throw fallbackError;
          }
          lastError = fallbackError;
        }
      }

      this.logger.error(
        `Échec ${this.providerLabel} et secours (statut ${lastError.status}${lastError.detail})`,
      );
      throw this.toPublicHttpError(lastError.status);
    }
  }

  /* sans modèle de secours : aucune nouvelle tentative sur 429, une seule après pause sur erreur serveur 5xx */
  private async handleNoFallbackFailure(
    messages: LlmMessage[],
    error: RetryableLlmError,
    deadline: number,
  ): Promise<string> {
    if (error.status === 429) {
      this.logger.error(`Échec ${this.providerLabel} (statut 429${error.detail})`);
      throw this.toPublicHttpError(429);
    }

    this.logger.warn(`Nouvelle tentative ${this.providerLabel} après statut ${error.status}${error.detail}`);
    await this.sleepWithinDeadline(this.retryDelayMs, deadline);
    try {
      return await this.requestOnce(messages, deadline);
    } catch (retryError) {
      if (retryError instanceof RetryableLlmError) {
        this.logger.error(
          `Échec ${this.providerLabel} après nouvelle tentative (statut ${retryError.status}${retryError.detail})`,
        );
        throw this.toPublicHttpError(retryError.status);
      }
      throw retryError;
    }
  }

  private async requestOnce(messages: LlmMessage[], deadline: number, modelOverride?: string): Promise<string> {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) {
      this.logger.error(`Délai global dépassé avant l’appel ${this.providerLabel}`);
      throw new ServiceUnavailableException('Service de génération temporairement indisponible');
    }

    /* chaque appel réellement envoyé (principal, secours, retry) est décompté du plafond global en base */
    await this.quota?.consumeOrThrow();

    const callTimeoutMs = Math.min(this.timeoutMs, remainingMs);
    let response: Response;
    try {
      response = await fetch(this.endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.getApiKey()}`,
        },
        body: JSON.stringify(this.buildBody(messages, modelOverride)),
        signal: AbortSignal.timeout(callTimeoutMs),
      });
    } catch (error) {
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        this.logger.error(`Délai dépassé lors de l’appel ${this.providerLabel}`);
      } else {
        this.logger.error(`Erreur réseau lors de l’appel ${this.providerLabel}`);
      }
      throw new ServiceUnavailableException('Service de génération temporairement indisponible');
    }

    if (!response.ok) {
      /* jamais le corps complet, la clé ou le prompt dans les logs : seulement statut, fournisseur amont et message court */
      if (response.status === 429 || response.status >= 500) {
        const detail = await this.readSafeErrorDetail(response);
        throw new RetryableLlmError(response.status, detail);
      }
      this.logger.error(`Erreur fournisseur ${this.providerLabel} (statut ${response.status})`);
      throw this.toPublicHttpError(response.status);
    }

    let payload: ChatCompletionResponse;
    try {
      payload = (await response.json()) as ChatCompletionResponse;
    } catch {
      this.logger.error(`Réponse JSON ${this.providerLabel} illisible`);
      throw new ServiceUnavailableException('Service de génération temporairement indisponible');
    }

    const content = payload.choices?.[0]?.message?.content?.trim();
    if (!content) {
      this.logger.error(`Réponse ${this.providerLabel} vide ou incomplète`);
      throw new ServiceUnavailableException('Service de génération temporairement indisponible');
    }
    return content;
  }

  /* évite d'attendre au-delà du budget global de 30 s */
  private async sleepWithinDeadline(ms: number, deadline: number): Promise<void> {
    const remainingMs = deadline - Date.now();
    if (remainingMs <= ms) {
      this.logger.error(`Délai global dépassé avant la nouvelle tentative ${this.providerLabel}`);
      throw new ServiceUnavailableException('Service de génération temporairement indisponible');
    }
    await new Promise((resolve) => setTimeout(resolve, ms));
  }

  /* extrait uniquement error.message et metadata.provider_name tronqués pour diagnostiquer les 429/5xx */
  private async readSafeErrorDetail(response: Response): Promise<string> {
    try {
      const data = (await response.json()) as ProviderErrorPayload;
      const provider = this.truncate(data.error?.metadata?.provider_name, MAX_LOG_PROVIDER_LEN);
      const message = this.truncate(data.error?.message, MAX_LOG_MESSAGE_LEN);
      const parts = [provider ? `fournisseur: ${provider}` : '', message ? `message: ${message}` : ''].filter(Boolean);
      return parts.length ? `, ${parts.join(', ')}` : '';
    } catch {
      return '';
    }
  }

  private truncate(value: unknown, maxLen: number): string {
    if (typeof value !== 'string') return '';
    const cleaned = value.replace(/\s+/g, ' ').trim();
    return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned;
  }

  private toPublicHttpError(status: number): HttpException {
    if (status === 429) {
      return new HttpException(
        'Service de réponse temporairement saturé, réessaie dans un instant',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return new ServiceUnavailableException('Service de génération temporairement indisponible');
  }
}
