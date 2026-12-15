import type { MigrationInterface, QueryRunner } from 'typeorm';

export class BgeM3Vector10241797100000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    /* passage de multilingual-e5-small (384) à @cf/baai/bge-m3 (1024) : les anciens morceaux sont incompatibles */
    await queryRunner.query(`
      DROP INDEX IF EXISTS chunks_embedding_hnsw_idx;
      TRUNCATE TABLE question_sources, questions, chunks, documents;
      ALTER TABLE chunks ALTER COLUMN embedding TYPE vector(1024);
      CREATE INDEX chunks_embedding_hnsw_idx ON chunks USING hnsw (embedding vector_cosine_ops);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS chunks_embedding_hnsw_idx;
      TRUNCATE TABLE question_sources, questions, chunks, documents;
      ALTER TABLE chunks ALTER COLUMN embedding TYPE vector(384);
      CREATE INDEX chunks_embedding_hnsw_idx ON chunks USING hnsw (embedding vector_cosine_ops);
    `);
  }
}
