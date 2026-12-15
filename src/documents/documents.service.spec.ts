import { UnprocessableEntityException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { EmbeddingsService } from '../embeddings/embeddings.service.js';
import { DocumentsService } from './documents.service.js';
import { PdfExtractor } from './pdf/pdf-extractor.js';

vi.mock('@huggingface/transformers', () => ({ env: {}, pipeline: vi.fn() }));

const VALID_PDF = Buffer.from('%PDF-1.7\ncontenu factice');
const LONG_TEXT =
  'Un texte suffisamment long pour dépasser le seuil minimal de cent caractères dans un document PDF. '.repeat(
    2,
  );

describe('DocumentsService (traitements PDF simultanés)', () => {
  let service: DocumentsService;
  const extract = vi.fn();
  const embedMany = vi.fn();
  const query = vi.fn();
  const transaction = vi.fn();

  beforeEach(async () => {
    extract.mockReset();
    embedMany.mockReset().mockResolvedValue([[0.1, 0.2]]);
    query.mockReset().mockResolvedValue([{ n: 0 }]);
    transaction
      .mockReset()
      .mockImplementation(
        async (fn: (m: { query: typeof query }) => Promise<unknown>) =>
          fn({
            query: vi
              .fn()
              .mockResolvedValueOnce([])
              .mockResolvedValueOnce([{ n: 0 }])
              .mockResolvedValueOnce([
                {
                  id: 'doc-1',
                  title: 'doc',
                  is_example: false,
                  page_count: 1,
                  created_at: new Date(),
                },
              ])
              .mockResolvedValueOnce([]),
          }),
      );

    const moduleRef = await Test.createTestingModule({
      providers: [
        DocumentsService,
        { provide: DataSource, useValue: { manager: { query }, transaction } },
        { provide: EmbeddingsService, useValue: { embedMany } },
        { provide: PdfExtractor, useValue: { extract } },
        {
          provide: ConfigService,
          useValue: {
            get: (k: string) => ({ MAX_PDF_MB: 20, MAX_PDF_PAGES: 15 })[k],
          },
        },
      ],
    }).compile();

    service = moduleRef.get(DocumentsService);
  });

  it('autorise deux traitements de PDF simultanés (plus de verrou en mémoire)', async () => {
    extract.mockResolvedValue({ pageCount: 1, pages: [LONG_TEXT] });

    const [first, second] = await Promise.all([
      service.upload(VALID_PDF, 'premier', { sessionId: 's1' }),
      service.upload(VALID_PDF, 'deuxième', { sessionId: 's2' }),
    ]);

    expect(first).toMatchObject({ id: 'doc-1' });
    expect(second).toMatchObject({ id: 'doc-1' });
    expect(extract).toHaveBeenCalledTimes(2);
    expect(embedMany).toHaveBeenCalledTimes(2);
  });

  it('propage les erreurs d’extraction sans bloquer les envois suivants', async () => {
    extract.mockRejectedValueOnce(
      new UnprocessableEntityException('PDF corrompu'),
    );
    await expect(
      service.upload(VALID_PDF, 'cassé', { sessionId: 's1' }),
    ).rejects.toThrow(UnprocessableEntityException);

    extract.mockResolvedValueOnce({ pageCount: 1, pages: [LONG_TEXT] });
    await expect(
      service.upload(VALID_PDF, 'suivant', { sessionId: 's1' }),
    ).resolves.toMatchObject({ id: 'doc-1' });
  });
});
