import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { EmbeddingsService } from '../embeddings/embeddings.service.js';
import { RetrievalService } from './retrieval.service.js';
import { DEFAULT_RETRIEVAL_LIMIT } from './retrieval.types.js';
import { DocumentForbiddenError, DocumentNotFoundError } from '../http/errors.js';

vi.mock('@huggingface/transformers', () => ({ env: {}, pipeline: vi.fn() }));

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_A = '22222222-2222-4222-8222-222222222222';
const SESSION_B = '33333333-3333-4333-8333-333333333333';

describe('RetrievalService', () => {
  let service: RetrievalService;
  const query = vi.fn();
  const embed = vi.fn();

  beforeEach(async () => {
    query.mockReset();
    embed.mockReset().mockResolvedValue([0.1, 0.2, 0.3]);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RetrievalService,
        { provide: DataSource, useValue: { query } },
        { provide: EmbeddingsService, useValue: { embed } },
        { provide: ConfigService, useValue: { get: vi.fn().mockReturnValue(0.4) } },
      ],
    }).compile();

    service = module.get(RetrievalService);
  });

  it('refuse un identifiant mal formé ou inexistant sans calculer d’embedding', async () => {
    const errInconnu = await service
      .findRelevantChunks({ documentId: 'pas-un-uuid', sessionId: SESSION_A, question: 'Test ?' })
      .catch((e: unknown) => e);
    expect(errInconnu).toBeInstanceOf(DocumentNotFoundError);
    expect((errInconnu as DocumentNotFoundError).code).toBe('DOCUMENT_NOT_FOUND');
    expect((errInconnu as DocumentNotFoundError).getStatus()).toBe(404);
    expect(query).not.toHaveBeenCalled();

    query.mockResolvedValueOnce([]);
    const errIntrouvable = await service
      .findRelevantChunks({ documentId: DOC_ID, sessionId: SESSION_A, question: 'Test ?' })
      .catch((e: unknown) => e);
    expect(errIntrouvable).toBeInstanceOf(DocumentNotFoundError);
    expect((errIntrouvable as DocumentNotFoundError).code).toBe('DOCUMENT_NOT_FOUND');
    expect(embed).not.toHaveBeenCalled();
  });

  it('refuse un document appartenant à une autre session', async () => {
    query.mockResolvedValueOnce([{ is_example: false, session_id: SESSION_B }]);

    const errInterdit = await service
      .findRelevantChunks({ documentId: DOC_ID, sessionId: SESSION_A, question: 'Secret ?' })
      .catch((e: unknown) => e);
    expect(errInterdit).toBeInstanceOf(DocumentForbiddenError);
    expect((errInterdit as DocumentForbiddenError).code).toBe('DOCUMENT_FORBIDDEN');
    expect((errInterdit as DocumentForbiddenError).getStatus()).toBe(403);
    expect(embed).not.toHaveBeenCalled();
  });

  it('refuse une limite invalide', async () => {
    await expect(
      service.findRelevantChunks({ documentId: DOC_ID, sessionId: SESSION_A, question: 'Test ?', limit: 0 }),
    ).rejects.toThrow(BadRequestException);
    expect(query).not.toHaveBeenCalled();
  });

  it('retourne les morceaux triés par proximité pour un exemple ou un document de la session', async () => {
    query
      .mockResolvedValueOnce([{ is_example: true, session_id: null }])
      .mockResolvedValueOnce([
        { id: 'c2', content: 'Passage pertinent', page: 3, position: 4, score: '0.88' },
        { id: 'c1', content: 'Autre passage', page: 1, position: 0, score: 0.83 },
      ]);

    const result = await service.findRelevantChunks({
      documentId: DOC_ID,
      sessionId: SESSION_A,
      question: 'Ma question ?',
    });

    expect(embed).toHaveBeenCalledWith('Ma question ?', 'query');
    expect(query).toHaveBeenNthCalledWith(
      2,
      expect.stringContaining('ORDER BY embedding <=> $1::vector'),
      ['[0.1,0.2,0.3]', DOC_ID, DEFAULT_RETRIEVAL_LIMIT],
    );
    expect(result).toEqual([
      { id: 'c2', content: 'Passage pertinent', page: 3, position: 4, score: 0.88 },
      { id: 'c1', content: 'Autre passage', page: 1, position: 0, score: 0.83 },
    ]);
  });

  it('renvoie une liste vide si le meilleur morceau est sous le seuil', async () => {
    query
      .mockResolvedValueOnce([{ is_example: false, session_id: SESSION_A }])
      .mockResolvedValueOnce([{ id: 'c1', content: 'Loin', page: 1, position: 0, score: 0.35 }]);

    const result = await service.findRelevantChunks({
      documentId: DOC_ID,
      sessionId: SESSION_A,
      question: 'Hors sujet ?',
      limit: 4,
    });

    expect(query).toHaveBeenNthCalledWith(2, expect.any(String), ['[0.1,0.2,0.3]', DOC_ID, 4]);
    expect(result).toEqual([]);
  });
});
