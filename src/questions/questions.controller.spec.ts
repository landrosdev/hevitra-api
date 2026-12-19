import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { configureHttpApp } from '../../test/helpers/http-app.js';
import { SessionGuard } from '../sessions/session.guard.js';
import { QuestionsController } from './questions.controller.js';
import { QuestionsService } from './questions.service.js';

const DOC_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';

describe('QuestionsController validation HTTP', () => {
  let app: INestApplication;
  const ask = vi.fn();

  beforeEach(async () => {
    ask.mockReset().mockResolvedValue({
      answer: 'Réponse [1].',
      sources: [],
      remainingQuestions: 0,
    });
    const moduleRef = await Test.createTestingModule({
      controllers: [QuestionsController],
      providers: [{ provide: QuestionsService, useValue: { ask } }],
    })
      .overrideGuard(SessionGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          context.switchToHttp().getRequest().hevitraSession = {
            id: SESSION_ID,
            questionCount: 0,
            createdAt: new Date(),
          };
          return true;
        },
      })
      .compile();
    app = moduleRef.createNestApplication();
    configureHttpApp(app);
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  const post = (body: unknown) =>
    request(app.getHttpServer())
      .post('/questions')
      .set('X-Session-Id', SESSION_ID)
      .send(body as object);

  it('question vide : QUESTION_EMPTY avec le message du contrat', async () => {
    const res = await post({ documentId: DOC_ID, question: '   ' }).expect(400);
    expect(res.body).toEqual({
      statusCode: 400,
      message: 'La question ne peut pas être vide',
      code: 'QUESTION_EMPTY',
    });
    expect(ask).not.toHaveBeenCalled();
  });

  it('question trop longue : QUESTION_TOO_LONG avec le message du contrat', async () => {
    const res = await post({
      documentId: DOC_ID,
      question: 'a'.repeat(501),
    }).expect(400);
    expect(res.body).toEqual({
      statusCode: 400,
      message: 'La question ne doit pas dépasser 500 caractères',
      code: 'QUESTION_TOO_LONG',
    });
    expect(ask).not.toHaveBeenCalled();
  });

  it('documentId non UUID : DOCUMENT_INVALID avec le message du contrat', async () => {
    const res = await post({
      documentId: 'pas-un-uuid',
      question: 'Question valide ?',
    }).expect(400);
    expect(res.body).toEqual({
      statusCode: 400,
      message: 'Identifiant de document invalide',
      code: 'DOCUMENT_INVALID',
    });
    expect(ask).not.toHaveBeenCalled();
  });

  it('champ manquant ou type incorrect : toujours un code stable et un message texte', async () => {
    const cases = [
      {
        body: { documentId: DOC_ID },
        code: 'QUESTION_INVALID',
      },
      {
        body: { question: 'Question valide ?' },
        code: 'DOCUMENT_INVALID',
      },
      {
        body: { documentId: DOC_ID, question: 42 },
        code: 'QUESTION_INVALID',
      },
      {
        body: { documentId: 42, question: 'Question valide ?' },
        code: 'DOCUMENT_INVALID',
      },
    ];

    for (const item of cases) {
      const res = await post(item.body).expect(400);
      expect(res.body).toMatchObject({
        statusCode: 400,
        code: item.code,
      });
      expect(typeof res.body.message).toBe('string');
    }
    expect(ask).not.toHaveBeenCalled();
  });

  it('corps JSON illisible : 400 avec code BAD_REQUEST', async () => {
    const res = await request(app.getHttpServer())
      .post('/questions')
      .set('X-Session-Id', SESSION_ID)
      .set('Content-Type', 'application/json')
      .send('{"documentId": ')
      .expect(400);
    expect(res.body).toMatchObject({
      statusCode: 400,
      code: 'BAD_REQUEST',
    });
    expect(typeof res.body.message).toBe('string');
  });

  it('question valide nettoyée : passe au service', async () => {
    await post({ documentId: DOC_ID, question: '  Bonjour ?  ' }).expect(201);
    expect(ask).toHaveBeenCalledWith(SESSION_ID, {
      documentId: DOC_ID,
      question: 'Bonjour ?',
    });
  });
});
