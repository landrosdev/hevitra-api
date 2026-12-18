import {
  FileMissingError,
  FileNotPdfError,
  FileTooLargeError,
  PdfNoTextError,
  PdfUnreadableError,
  SessionDocumentLimitError,
} from '../http/errors.js';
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
            get: (k: string) => ({ MAX_PDF_MB: 4, MAX_PDF_PAGES: 15 })[k],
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

describe('DocumentsService (validations de l’envoi)', () => {
  const sessionId = 's1';
  let service: DocumentsService;
  const extract = vi.fn();
  const embedMany = vi.fn();
  const query = vi.fn();
  const transaction = vi.fn();

  beforeEach(async () => {
    extract.mockReset();
    embedMany.mockReset();
    query.mockReset().mockResolvedValue([{ n: 0 }]);
    transaction.mockReset();

    const moduleRef = await Test.createTestingModule({
      providers: [
        DocumentsService,
        { provide: DataSource, useValue: { manager: { query }, transaction } },
        { provide: EmbeddingsService, useValue: { embedMany } },
        { provide: PdfExtractor, useValue: { extract } },
        {
          provide: ConfigService,
          useValue: {
            get: (k: string) => ({ MAX_PDF_MB: 1, MAX_PDF_PAGES: 10 })[k],
          },
        },
      ],
    }).compile();

    service = moduleRef.get(DocumentsService);
  });

  const assertCode = async (
    call: Promise<unknown>,
    expected: { code: string; status: number; message?: string },
  ) => {
    const error = await call.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpExceptionFromCode(expected.code));
    expect((error as { code?: string }).code).toBe(expected.code);
    expect((error as { getStatus?: () => number }).getStatus?.()).toBe(
      expected.status,
    );
    if (expected.message) {
      expect((error as { message?: string }).message).toBe(expected.message);
    }
  };

  it('fichier absent : FILE_MISSING (400)', async () => {
    await assertCode(service.upload(undefined, 'x.pdf', { sessionId }), {
      code: 'FILE_MISSING',
      status: 400,
      message: 'Aucun fichier reçu : envoie le PDF dans le champ "file"',
    });
  });

  it('fichier trop gros : FILE_TOO_LARGE (413)', async () => {
    const tooBig = Buffer.concat([
      Buffer.from('%PDF-1.7\n'),
      Buffer.alloc(1.5 * 1024 * 1024, 'a'),
    ]);
    await assertCode(service.upload(tooBig, 'gros.pdf', { sessionId }), {
      code: 'FILE_TOO_LARGE',
      status: 413,
      message: 'Fichier trop volumineux : le maximum est de 1 Mo',
    });
  });

  it('fichier non PDF : FILE_NOT_PDF (415)', async () => {
    const notPdf = Buffer.from('Ceci est du texte, pas un PDF.'.repeat(10));
    await assertCode(service.upload(notPdf, 'faux.pdf', { sessionId }), {
      code: 'FILE_NOT_PDF',
      status: 415,
      message: "Le fichier n'est pas un PDF",
    });
  });

  it('PDF sans texte lisible : PDF_NO_TEXT (422)', async () => {
    extract.mockResolvedValueOnce({ pageCount: 1, pages: ['page courte'] });
    await assertCode(
      service.upload(VALID_PDF, 'scanne.pdf', { sessionId }),
      {
        code: 'PDF_NO_TEXT',
        status: 422,
      },
    );
  });

  it('PDF illisible ou corrompu : PDF_UNREADABLE (422)', async () => {
    extract.mockRejectedValueOnce(new PdfUnreadableError('PDF illisible ou corrompu'));
    await assertCode(
      service.upload(VALID_PDF, 'casse.pdf', { sessionId }),
      {
        code: 'PDF_UNREADABLE',
        status: 422,
        message: 'PDF illisible ou corrompu',
      },
    );
  });

  it('plafond de 3 documents par session : SESSION_DOCUMENT_LIMIT (403)', async () => {
    query.mockResolvedValueOnce([{ n: 3 }]);
    await assertCode(
      service.upload(VALID_PDF, 'quatrieme.pdf', { sessionId }),
      {
        code: 'SESSION_DOCUMENT_LIMIT',
        status: 403,
        message: 'Limite de 3 documents par session atteinte',
      },
    );
  });
});

/* mappe un code vers la classe d’erreur correspondante pour l’assertion instanceof */
function HttpExceptionFromCode(code: string): new (message?: string) => unknown {
  const classes: Record<string, new (message?: string) => unknown> = {
    FILE_MISSING: FileMissingError,
    FILE_TOO_LARGE: FileTooLargeError,
    FILE_NOT_PDF: FileNotPdfError,
    PDF_NO_TEXT: PdfNoTextError,
    PDF_UNREADABLE: PdfUnreadableError,
    SESSION_DOCUMENT_LIMIT: SessionDocumentLimitError,
  };
  const klass = classes[code];
  if (!klass) throw new Error(`code de test inconnu : ${code}`);
  return klass as new (message?: string) => unknown;
}

