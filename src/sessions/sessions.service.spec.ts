import { HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { SessionsService } from './sessions.service.js';
import { SessionQuestionLimitError } from '../http/errors.js';

describe('SessionsService (limite de questions)', () => {
  let service: SessionsService;
  const query = vi.fn();

  beforeEach(async () => {
    query.mockReset();

    const moduleRef = await Test.createTestingModule({
      providers: [
        SessionsService,
        { provide: DataSource, useValue: { query } },
        {
          provide: ConfigService,
          useValue: { get: () => 3 },
        },
      ],
    }).compile();

    service = moduleRef.get(SessionsService);
  });

  it('consomme les questions jusqu’au plafond puis renvoie SESSION_QUESTION_LIMIT en 429', async () => {
    /* mise à jour réussie tant que question_count < maxQuestions */
    query
      .mockResolvedValueOnce([{ id: 's1', question_count: 1, created_at: new Date() }])
      .mockResolvedValueOnce([{ id: 's1', question_count: 2, created_at: new Date() }])
      .mockResolvedValueOnce([{ id: 's1', question_count: 3, created_at: new Date() }])
      /* 4e tentative : la mise à jour ne touche aucune ligne (plafond atteint) */
      .mockResolvedValueOnce([]);

    expect(await service.consumeQuestion('s1')).toBe(2);
    expect(await service.consumeQuestion('s1')).toBe(1);
    expect(await service.consumeQuestion('s1')).toBe(0);

    const error = await service.consumeQuestion('s1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SessionQuestionLimitError);
    expect((error as SessionQuestionLimitError).code).toBe('SESSION_QUESTION_LIMIT');
    expect((error as SessionQuestionLimitError).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect((error as SessionQuestionLimitError).message).toBe(
      'Limite de 3 questions atteinte pour cette session',
    );
  });

  it('findById renvoie null quand la session n’existe pas', async () => {
    query.mockResolvedValueOnce([]);
    expect(await service.findById('inconnu')).toBeNull();
  });
});
