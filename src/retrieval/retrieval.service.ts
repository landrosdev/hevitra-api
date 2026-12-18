import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { Env } from '../config/env.schema.js';
import { EmbeddingsService } from '../embeddings/embeddings.service.js';
import { DEFAULT_RETRIEVAL_LIMIT, type RetrieveChunksParams, type RetrievedChunk } from './retrieval.types.js';
import { DocumentForbiddenError, DocumentNotFoundError } from '../http/errors.js';

interface DocumentAccessRow {
  is_example: boolean;
  session_id: string | null;
}

interface ChunkSearchRow {
  id: string;
  content: string;
  page: number | null;
  position: number;
  score: number | string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class RetrievalService {
  private readonly minScore: number;

  constructor(
    private readonly dataSource: DataSource,
    private readonly embeddings: EmbeddingsService,
    config: ConfigService<Env, true>,
  ) {
    this.minScore = config.get('RETRIEVAL_MIN_SCORE', { infer: true });
  }

  /* vérifie l'accès au document puis renvoie les morceaux triés par proximité (liste vide sous le seuil) */
  async findRelevantChunks({
    documentId,
    sessionId,
    question,
    limit = DEFAULT_RETRIEVAL_LIMIT,
  }: RetrieveChunksParams): Promise<RetrievedChunk[]> {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new BadRequestException('Le nombre de morceaux demandés doit être un entier positif');
    }
    await this.assertDocumentAccess(documentId, sessionId);

    const vector = await this.embeddings.embed(question, 'query');
    const vectorLiteral = `[${vector.join(',')}]`;
    const rows = await this.dataSource.query<ChunkSearchRow[]>(
      `SELECT id, content, page, position, (1 - (embedding <=> $1::vector)) AS score
       FROM chunks
       WHERE document_id = $2
       ORDER BY embedding <=> $1::vector
       LIMIT $3`,
      [vectorLiteral, documentId, limit],
    );

    /* si même le meilleur passage est sous le seuil, le sujet est absent du document */
    if (!rows.length || Number(rows[0].score) < this.minScore) {
      return [];
    }

    return rows.map((row) => ({
      id: row.id,
      content: row.content,
      page: row.page,
      position: row.position,
      score: Number(row.score),
    }));
  }

  /* bloque l'accès avant tout calcul si le document n'est ni un exemple ni à la session */
  private async assertDocumentAccess(documentId: string, sessionId: string): Promise<void> {
    const [doc] = UUID_RE.test(documentId)
      ? await this.dataSource.query<DocumentAccessRow[]>(
          `SELECT is_example, session_id FROM documents WHERE id = $1`,
          [documentId],
        )
      : [];

    if (!doc) {
      throw new DocumentNotFoundError();
    }
    if (!doc.is_example && doc.session_id !== sessionId) {
      throw new DocumentForbiddenError();
    }
  }
}
