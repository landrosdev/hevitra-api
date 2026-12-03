import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers';

const MODEL_ID = 'Xenova/multilingual-e5-small';

@Injectable()
export class EmbeddingsService implements OnModuleInit {
  private readonly logger = new Logger(EmbeddingsService.name);
  private extractor: FeatureExtractionPipeline;

  async onModuleInit() {
    /* le modèle est chargé une seule fois au démarrage (téléchargé au premier lancement) */
    const start = Date.now();
    /* q8 : version quantifiée (118 Mo au lieu de 470 Mo en fp32), qualité quasi identique */
    this.extractor = (await pipeline('feature-extraction', MODEL_ID, {
      dtype: 'q8',
    })) as FeatureExtractionPipeline;
    this.logger.log(`Modèle ${MODEL_ID} chargé en ${Date.now() - start} ms`);
  }

  private async embed(text: string): Promise<number[]> {
    const output = await this.extractor(text, {
      pooling: 'mean',
      normalize: true,
    });
    return Array.from(output.data as Float32Array);
  }

  /* pour la question de l'utilisateur */
  embedQuery(text: string) {
    return this.embed(`query: ${text}`);
  }

  /* pour les morceaux de documents */
  embedPassage(text: string) {
    return this.embed(`passage: ${text}`);
  }
}
