import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { DocumentsService } from '../src/documents/documents.service.js';
import { DocumentForbiddenError } from '../src/http/errors.js';
import { RetrievalService } from '../src/retrieval/retrieval.service.js';
import { SessionsService } from '../src/sessions/sessions.service.js';
import { configureHttpApp } from './helpers/http-app.js';
import { frenchPage, makePdf } from './helpers/pdf.js';

process.env.MAX_QUESTIONS_PER_SESSION = '3';
process.env.RETRIEVAL_MIN_SCORE = '0.40';

describe('Retrieval (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let sessions: SessionsService;
  let documents: DocumentsService;
  let retrieval: RetrievalService;
  let exampleDocId: string;
  let sessionId: string;
  const createdSessions: string[] = [];

  beforeAll(async () => {
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureHttpApp(app);
    await app.init();
    db = app.get(DataSource);
    sessions = app.get(SessionsService);
    documents = app.get(DocumentsService);
    retrieval = app.get(RetrievalService);

    const created = await sessions.create();
    sessionId = created.sessionId;
    createdSessions.push(sessionId);

    const [example] = await db.query<{ id: string }[]>(
      `SELECT id FROM documents WHERE is_example = true AND title = 'Guide de la photosynthèse'`,
    );
    expect(example).toBeDefined();
    exampleDocId = example.id;
  });

  afterAll(async () => {
    if (createdSessions.length) await db.query('DELETE FROM sessions WHERE id = ANY($1)', [createdSessions]);
    await app.close();
  });

  it('trouve le bon passage dans le top 3 pour au moins 4 questions sur 5 sur un document exemple', async () => {
    const cases = [
      { question: 'Où se déroule la photosynthèse dans les feuilles ?', expectedPage: 1, keyword: 'chloroplastes' },
      { question: 'Quel est le rôle de la chlorophylle pendant la phase lumineuse ?', expectedPage: 2, keyword: 'énergie lumineuse' },
      { question: "Qu'est-ce que la photorespiration et quelle enzyme la provoque ?", expectedPage: 2, keyword: 'Rubisco' },
      { question: "Comment les cactus économisent-ils l'eau ?", expectedPage: 3, keyword: 'cactus' },
      { question: 'Quels sont les trois facteurs qui limitent la vitesse de la photosynthèse ?', expectedPage: 3, keyword: 'température' },
    ];

    let hitsInTop3 = 0;
    for (const c of cases) {
      const results = await retrieval.findRelevantChunks({ documentId: exampleDocId, sessionId, question: c.question });
      expect(results.length).toBeGreaterThan(0);
      expect(results.length).toBeLessThanOrEqual(5);
      /* tri par proximité décroissante (distance croissante) */
      for (let i = 1; i < results.length; i++) {
        expect(results[i - 1].score).toBeGreaterThanOrEqual(results[i].score);
      }
      const top3 = results.slice(0, 3);
      if (top3.some((r) => r.page === c.expectedPage && r.content.includes(c.keyword))) {
        hitsInTop3++;
      }
    }

    expect(hitsInTop3).toBeGreaterThanOrEqual(4);
  });

  it('renvoie une liste vide ou un score clairement inférieur pour 3 questions hors sujet', async () => {
    const offTopic = [
      'Quelle est la recette de la tarte aux pommes ?',
      'Qui a remporté la Coupe du monde de football en 1998 ?',
      'Comment configurer un serveur Nginx avec Docker ?',
    ];

    for (const question of offTopic) {
      const results = await retrieval.findRelevantChunks({ documentId: exampleDocId, sessionId, question });
      expect(results).toEqual([]);
    }
  });

  it('retrouve le bon passage avec une question en anglais sur un document en français', async () => {
    const results = await retrieval.findRelevantChunks({
      documentId: exampleDocId,
      sessionId,
      question: 'What is the Calvin cycle and where does it take place?',
      limit: 2,
    });

    expect(results).toHaveLength(2);
    expect(results[0].page).toBe(2);
    expect(results[0].content).toContain('cycle de Calvin');
  });

  it("refuse l'accès au document d'une autre session", async () => {
    const other = await sessions.create();
    createdSessions.push(other.sessionId);

    const uploaded = await documents.upload(await makePdf([frenchPage(1, 120)]), 'confidentiel', {
      sessionId: other.sessionId,
    });

    const error = await retrieval
      .findRelevantChunks({ documentId: uploaded.id, sessionId, question: 'Contenu ?' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DocumentForbiddenError);
    expect((error as DocumentForbiddenError).getStatus()).toBe(403);
    expect((error as DocumentForbiddenError).code).toBe('DOCUMENT_FORBIDDEN');

    const res = await request(app.getHttpServer())
      .post('/questions')
      .set('X-Session-Id', sessionId)
      .send({ documentId: uploaded.id, question: 'Contenu ?' })
      .expect(403);
    expect(res.body.code).toBe('DOCUMENT_FORBIDDEN');

    /* le propriétaire du document y a bien accès */
    const ownerResults = await retrieval.findRelevantChunks({
      documentId: uploaded.id,
      sessionId: other.sessionId,
      question: "Où la photosynthèse transforme-t-elle l'énergie lumineuse ?",
    });
    expect(ownerResults.length).toBeGreaterThan(0);
  });
});
