import { Inject, Injectable, InternalServerErrorException, OnModuleInit, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  DEFAULT_EMBEDDING_DIMS,
  EMBEDDINGS_PROVIDER,
  type EmbeddingKind,
  type EmbeddingsProvider,
} from './embeddings.types.js';

export type { EmbeddingKind };

@Injectable()
export class EmbeddingsService implements OnModuleInit {
  private expectedDims = DEFAULT_EMBEDDING_DIMS;

  constructor(
    @Inject(EMBEDDINGS_PROVIDER) private readonly provider: EmbeddingsProvider,
    @Optional() private readonly dataSource?: DataSource,
  ) {}

  async onModuleInit(): Promise<void> {
    if ('init' in this.provider && typeof this.provider.init === 'function') {
      await (this.provider as { init: () => Promise<void> }).init();
    }
    if (this.dataSource) {
      const dims = await this.readDatabaseVectorDimension(this.dataSource);
      if (dims) this.expectedDims = dims;
    }
  }

  async embed(text: string, kind: EmbeddingKind): Promise<number[]> {
    const vector = await this.provider.embed(text, kind);
    this.assertDimension(vector);
    return vector;
  }

  async embedMany(texts: string[], kind: EmbeddingKind): Promise<number[][]> {
    const vectors = await this.provider.embedMany(texts, kind);
    for (const vector of vectors) {
      this.assertDimension(vector);
    }
    return vectors;
  }

  private assertDimension(vector: number[]): void {
    if (vector.length !== this.expectedDims) {
      throw new InternalServerErrorException(
        `Dimension d'embedding incompatible : reçu ${vector.length}, la base attend ${this.expectedDims}`,
      );
    }
  }

  private async readDatabaseVectorDimension(dataSource: DataSource): Promise<number | null> {
    const rows = await dataSource.query<{ type: string }[]>(
      `SELECT format_type(a.atttypid, a.atttypmod) AS type
       FROM pg_attribute a
       JOIN pg_class c ON c.oid = a.attrelid
       WHERE c.relname = 'chunks' AND a.attname = 'embedding' AND NOT a.attisdropped`,
    );
    const match = rows[0]?.type?.match(/^vector\((\d+)\)$/);
    return match ? Number(match[1]) : null;
  }
}
