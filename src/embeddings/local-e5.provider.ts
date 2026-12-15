import { Injectable, Logger } from '@nestjs/common';
import type { FeatureExtractionPipeline } from '@huggingface/transformers';
import type { EmbeddingKind, EmbeddingsProvider } from './embeddings.types.js';

const MODEL_ID = 'Xenova/multilingual-e5-small';

/* fournisseur local e5 (dev) : chargé à la demande pour ne pas importer onnxruntime quand Cloudflare est actif */
@Injectable()
export class LocalE5EmbeddingsProvider implements EmbeddingsProvider {
  private readonly logger = new Logger(LocalE5EmbeddingsProvider.name);
  private extractor?: FeatureExtractionPipeline;

  async init(): Promise<void> {
    if (this.extractor) return;
    /* import dynamique par variable : le bundler Vercel ne doit pas tracer ce module (dev uniquement, hors paquet prod) */
    const loader = '@huggingface/transformers';
    let loaded: typeof import('@huggingface/transformers');
    try {
      loaded = (await import(
        loader
      )) as typeof import('@huggingface/transformers');
    } catch {
      throw new Error(
        'Fournisseur local indisponible : @huggingface/transformers est une dépendance de développement (absente du paquet Vercel) ; en production, utiliser EMBEDDINGS_PROVIDER=cloudflare',
      );
    }
    const { env, pipeline } = loaded;
    if (process.env.EMBEDDINGS_CACHE_DIR) {
      env.cacheDir = process.env.EMBEDDINGS_CACHE_DIR;
    }
    if (process.env.EMBEDDINGS_OFFLINE === 'true') {
      env.allowRemoteModels = false;
    }

    const start = Date.now();
    this.extractor = (await pipeline('feature-extraction', MODEL_ID, {
      dtype: 'q8',
    })) as FeatureExtractionPipeline;
    this.logger.log(`Modèle ${MODEL_ID} chargé en ${Date.now() - start} ms`);
  }

  /* 'query' pour la question, 'passage' pour les morceaux de documents (préfixes propres à e5) */
  async embed(text: string, kind: EmbeddingKind): Promise<number[]> {
    await this.init();
    const output = await this.extractor!(`${kind}: ${text}`, {
      pooling: 'mean',
      normalize: true,
    });
    return Array.from(output.data as Float32Array);
  }

  async embedMany(
    texts: string[],
    kind: EmbeddingKind,
    batchSize = 8,
  ): Promise<number[][]> {
    await this.init();
    const vectors: number[][] = [];
    for (let i = 0; i < texts.length; i += batchSize) {
      const batch = texts.slice(i, i + batchSize).map((t) => `${kind}: ${t}`);
      const output = await this.extractor!(batch, {
        pooling: 'mean',
        normalize: true,
      });
      vectors.push(...(output.tolist() as number[][]));
    }
    return vectors;
  }
}
