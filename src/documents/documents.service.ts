import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  PayloadTooLargeException,
  UnprocessableEntityException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, type EntityManager } from 'typeorm';
import type { Env } from '../config/env.schema.js';
import { EmbeddingsService } from '../embeddings/embeddings.service.js';
import { chunkPages } from './chunker.js';
import {
  type DocumentView,
  MAX_DOCUMENTS_PER_SESSION,
  MIN_DOCUMENT_CHARS,
  type UploadedDocumentView,
} from './document.types.js';
import { PdfExtractor } from './pdf/pdf-extractor.js';
import { MIN_PAGE_CHARS, cleanPageText, isPdf } from './pdf/pdf-text.js';

interface DocumentRow {
  id: string;
  title: string;
  is_example: boolean;
  page_count: number | null;
  created_at: Date;
}

/* propriétaire du document : une session, ou aucun pour un exemple partagé */
type Owner = { sessionId: string } | { example: true };

@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);
  readonly maxBytes: number;
  readonly maxMb: number;
  private readonly maxPages: number;

  constructor(
    private readonly dataSource: DataSource,
    private readonly embeddings: EmbeddingsService,
    private readonly extractor: PdfExtractor,
    config: ConfigService<Env, true>,
  ) {
    this.maxMb = config.get('MAX_PDF_MB', { infer: true });
    this.maxBytes = Math.floor(this.maxMb * 1024 * 1024);
    this.maxPages = config.get('MAX_PDF_PAGES', { infer: true });
  }

  /* exemples + documents de cette session uniquement, jamais ceux d'une autre */
  async list(sessionId: string): Promise<DocumentView[]> {
    const rows = await this.dataSource.query<DocumentRow[]>(
      `SELECT id, title, is_example, page_count, created_at FROM documents
       WHERE is_example OR session_id = $1
       ORDER BY is_example DESC, created_at`,
      [sessionId],
    );
    return rows.map((r) => this.toView(r));
  }

  async findExampleByTitle(title: string): Promise<boolean> {
    const rows = await this.dataSource.query(
      `SELECT 1 FROM documents WHERE is_example AND title = $1`,
      [title],
    );
    return rows.length > 0;
  }

  /* toutes les validations bon marché d'abord, puis extraction, découpage, embeddings, et une seule transaction */
  async upload(
    buffer: Buffer | undefined,
    title: string,
    owner: Owner,
  ): Promise<UploadedDocumentView> {
    if (!buffer?.length)
      throw new BadRequestException(
        'Aucun fichier reçu : envoie le PDF dans le champ "file"',
      );
    if (buffer.length > this.maxBytes) throw this.tooLarge();
    if (!isPdf(buffer))
      throw new UnsupportedMediaTypeException("Le fichier n'est pas un PDF");
    if ('sessionId' in owner)
      await this.assertBelowLimit(this.dataSource.manager, owner.sessionId);

    /* pas de verrou en mémoire : en serverless, les instances ne le partageraient pas ; les limites par session et par IP protègent l'usage */
    const started = Date.now();
    const { pageCount, pages } = await this.extractor.extract(
      buffer,
      this.maxPages,
    );
    const extractedMs = Date.now() - started;

    const textPages = pages
      .map((raw, i) => ({ page: i + 1, text: cleanPageText(raw) }))
      .filter((p) => p.text.length >= MIN_PAGE_CHARS);
    const totalChars = textPages.reduce((n, p) => n + p.text.length, 0);
    if (totalChars < MIN_DOCUMENT_CHARS) {
      throw new UnprocessableEntityException(
        "Ce PDF ne contient pas de texte lisible (PDF scanné ?) : la reconnaissance d'images (OCR) n'est pas prise en charge",
      );
    }

    const chunks = chunkPages(textPages);
    const vectors = await this.embeddings.embedMany(
      chunks.map((c) => c.content),
      'passage',
    );
    const embeddedMs = Date.now() - started - extractedMs;

    /* calculs lents avant la transaction : elle ne fait qu'écrire, document et morceaux ensemble ou pas du tout */
    const document = await this.dataSource.transaction(async (manager) => {
      if ('sessionId' in owner)
        await this.assertBelowLimit(manager, owner.sessionId, true);
      const [row] = await manager.query<DocumentRow[]>(
        `INSERT INTO documents (session_id, title, is_example, page_count)
           VALUES ($1, $2, $3, $4) RETURNING id, title, is_example, page_count, created_at`,
        [
          'sessionId' in owner ? owner.sessionId : null,
          title,
          !('sessionId' in owner),
          pageCount,
        ],
      );
      await this.insertChunks(manager, row.id, chunks, vectors);
      return row;
    });

    /* jamais le contenu ni le titre dans les logs : seulement des mesures */
    this.logger.log(
      `Document traité : ${pageCount} pages, ${chunks.length} morceaux, extraction ${extractedMs} ms, embeddings ${embeddedMs} ms, total ${Date.now() - started} ms`,
    );
    return { ...this.toView(document), chunkCount: chunks.length };
  }

  tooLarge(): PayloadTooLargeException {
    return new PayloadTooLargeException(
      `Fichier trop volumineux : le maximum est de ${this.maxMb} Mo`,
    );
  }

  /* avec lock, la ligne de session est verrouillée : deux envois simultanés ne peuvent pas dépasser le plafond */
  private async assertBelowLimit(
    manager: EntityManager,
    sessionId: string,
    lock = false,
  ): Promise<void> {
    if (lock)
      await manager.query(`SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE`, [
        sessionId,
      ]);
    const [{ n }] = await manager.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM documents WHERE session_id = $1`,
      [sessionId],
    );
    if (n >= MAX_DOCUMENTS_PER_SESSION) {
      throw new ForbiddenException(
        `Limite de ${MAX_DOCUMENTS_PER_SESSION} documents par session atteinte`,
      );
    }
  }

  /* une seule requête pour tous les morceaux ; le vecteur passe en texte '[...]' que pgvector convertit */
  private async insertChunks(
    manager: EntityManager,
    documentId: string,
    chunks: { page: number; position: number; content: string }[],
    vectors: number[][],
  ): Promise<void> {
    const params: unknown[] = [documentId];
    const values = chunks.map((c, i) => {
      params.push(c.content, c.page, c.position, `[${vectors[i].join(',')}]`);
      const k = params.length;
      return `($1, $${k - 3}, $${k - 2}, $${k - 1}, $${k})`;
    });
    await manager.query(
      `INSERT INTO chunks (document_id, content, page, position, embedding) VALUES ${values.join(', ')}`,
      params,
    );
  }

  private toView(row: DocumentRow): DocumentView {
    return {
      id: row.id,
      title: row.title,
      isExample: row.is_example,
      pageCount: row.page_count,
      createdAt: new Date(row.created_at).toISOString(),
    };
  }
}
