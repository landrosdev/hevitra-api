import { HttpException, HttpStatus, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import type { EmbeddingKind, EmbeddingsProvider } from './embeddings.types.js';

const BGE_M3_MODEL = '@cf/baai/bge-m3';
const DEFAULT_BATCH_SIZE = 20;
const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_RETRY_DELAY_MS = 1_000;

interface CloudflareEmbeddingResponse {
  success?: boolean;
  result?: {
    data?: unknown;
    shape?: unknown;
  };
}

class RetryableCloudflareError extends Error {
  constructor(readonly status: number) {
    super(`Erreur serveur Cloudflare (${status})`);
  }
}

/* client REST Cloudflare Workers AI pour @cf/baai/bge-m3 (aucun préfixe query:/passage: requis) */
@Injectable()
export class CloudflareEmbeddingsProvider implements EmbeddingsProvider {
  private readonly logger = new Logger(CloudflareEmbeddingsProvider.name);
  private readonly endpointUrl: string;
  private readonly apiToken: string;
  private timeoutMs = DEFAULT_TIMEOUT_MS;
  private retryDelayMs = DEFAULT_RETRY_DELAY_MS;
  private batchSize = DEFAULT_BATCH_SIZE;

  constructor(config: ConfigService<Env, true>) {
    const accountId = config.get('CLOUDFLARE_ACCOUNT_ID', { infer: true }) ?? '';
    this.apiToken = config.get('CLOUDFLARE_API_TOKEN', { infer: true }) ?? '';
    this.endpointUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${BGE_M3_MODEL}`;
  }

  async embed(text: string, kind: EmbeddingKind): Promise<number[]> {
    const [vector] = await this.embedMany([text], kind);
    return vector;
  }

  async embedMany(texts: string[], _kind: EmbeddingKind): Promise<number[][]> {
    if (texts.length === 0) return [];
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += this.batchSize) {
      const batch = texts.slice(i, i + this.batchSize);
      vectors.push(...(await this.embedBatchWithRetry(batch)));
    }
    return vectors;
  }

  private async embedBatchWithRetry(batch: string[]): Promise<number[][]> {
    try {
      return await this.requestBatch(batch);
    } catch (error) {
      if (!(error instanceof RetryableCloudflareError)) {
        throw error;
      }
      this.logger.warn(`Nouvelle tentative Cloudflare embeddings après statut ${error.status}`);
      await new Promise((resolve) => setTimeout(resolve, this.retryDelayMs));
      try {
        return await this.requestBatch(batch);
      } catch (retryError) {
        if (retryError instanceof RetryableCloudflareError) {
          this.logger.error(`Échec Cloudflare embeddings après nouvelle tentative (statut ${retryError.status})`);
          throw new ServiceUnavailableException('Service d’embeddings temporairement indisponible');
        }
        throw retryError;
      }
    }
  }

  private async requestBatch(batch: string[]): Promise<number[][]> {
    let response: Response;
    try {
      response = await fetch(this.endpointUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiToken}`,
        },
        body: JSON.stringify({ text: batch }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        this.logger.error('Délai dépassé lors de l’appel Cloudflare embeddings');
      } else {
        this.logger.error('Erreur réseau lors de l’appel Cloudflare embeddings');
      }
      throw new ServiceUnavailableException('Service d’embeddings temporairement indisponible');
    }

    if (!response.ok) {
      /* jamais le jeton, le texte des documents ni le corps brut dans les logs */
      if (response.status >= 500) {
        throw new RetryableCloudflareError(response.status);
      }
      this.logger.error(`Erreur Cloudflare embeddings (statut ${response.status})`);
      if (response.status === 429) {
        throw new HttpException(
          'Service d’embeddings temporairement saturé, réessaie dans un instant',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      throw new ServiceUnavailableException('Service d’embeddings temporairement indisponible');
    }

    let payload: CloudflareEmbeddingResponse;
    try {
      payload = (await response.json()) as CloudflareEmbeddingResponse;
    } catch {
      this.logger.error('Réponse JSON Cloudflare embeddings illisible');
      throw new ServiceUnavailableException('Service d’embeddings temporairement indisponible');
    }

    const data = payload.result?.data;
    if (
      payload.success === false ||
      !Array.isArray(data) ||
      data.length !== batch.length ||
      !data.every((vec) => Array.isArray(vec) && vec.length > 0 && vec.every((n) => typeof n === 'number'))
    ) {
      this.logger.error('Réponse Cloudflare embeddings invalide ou incomplète');
      throw new ServiceUnavailableException('Service d’embeddings temporairement indisponible');
    }

    return data as number[][];
  }
}
