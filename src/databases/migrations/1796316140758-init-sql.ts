import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InitSql1796316140758 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    /* extension pour la recherche par vecteurs */
    await queryRunner.query(`
      CREATE EXTENSION IF NOT EXISTS vector;
    `);

    await queryRunner.query(`
      CREATE TABLE sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        question_count int NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      /* nettoyage des sessions de plus de 24 h */
      CREATE INDEX sessions_created_at_idx ON sessions (created_at);
    `);

    /* les documents d'exemple n'ont pas de session : ils sont partagés */
    await queryRunner.query(`
      CREATE TABLE documents (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id uuid REFERENCES sessions(id) ON DELETE CASCADE,
        title text NOT NULL,
        is_example boolean NOT NULL DEFAULT false,
        page_count int,
        created_at timestamptz NOT NULL DEFAULT now(),
        /* pas de document orphelin : soit exemple, soit rattaché à une session */
        CONSTRAINT documents_example_or_session_chk
          CHECK (is_example OR session_id IS NOT NULL)
      );
      CREATE INDEX documents_session_id_idx ON documents (session_id);
    `);

    await queryRunner.query(`
      CREATE TABLE chunks (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        content text NOT NULL,
        page int,
        position int NOT NULL,
        /* 384 = taille des vecteurs de multilingual-e5-small */
        embedding vector(384)
      );
      CREATE INDEX chunks_document_id_idx ON chunks (document_id);
      /* recherche des morceaux les plus proches avec l'opérateur <=> (distance cosinus) */
      CREATE INDEX chunks_embedding_hnsw_idx ON chunks USING hnsw (embedding vector_cosine_ops);
    `);

    await queryRunner.query(`
      CREATE TABLE questions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        question text NOT NULL,
        answer text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX questions_session_id_idx ON questions (session_id);
      CREATE INDEX questions_document_id_idx ON questions (document_id);
    `);

    await queryRunner.query(`
      CREATE TABLE question_sources (
        question_id uuid REFERENCES questions(id) ON DELETE CASCADE,
        chunk_id uuid REFERENCES chunks(id) ON DELETE CASCADE,
        PRIMARY KEY (question_id, chunk_id)
      );
      /* la clé primaire couvre question_id ; il faut un index pour supprimer par chunk_id */
      CREATE INDEX question_sources_chunk_id_idx ON question_sources (chunk_id);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    /* ordre inverse de la création, à cause des clés étrangères */
    await queryRunner.query(`
      DROP TABLE IF EXISTS question_sources;
      DROP TABLE IF EXISTS questions;
      DROP TABLE IF EXISTS chunks;
      DROP TABLE IF EXISTS documents;
      DROP TABLE IF EXISTS sessions;
      DROP EXTENSION IF EXISTS vector;
    `);
  }
}
