import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { EmbeddingsService } from '../src/embeddings/embeddings.service.js';
import {
  LlmRateLimitedError,
  LlmUnavailableError,
} from '../src/http/errors.js';
import { LLM_PROVIDER, type LlmMessage } from '../src/llm/llm.types.js';
import { MAX_QUESTION_CHARS } from '../src/questions/question.types.js';
import { IpRateLimitService } from '../src/rate-limit/ip-rate-limit.service.js';
import { DOCUMENT_UPLOAD_LIMIT } from '../src/documents/document.types.js';
import { SESSION_CREATE_LIMIT } from '../src/sessions/session.types.js';
import { SessionsService } from '../src/sessions/sessions.service.js';
import { configureHttpApp } from './helpers/http-app.js';
import { frenchPage, makeImageOnlyPdf, makePdf } from './helpers/pdf.js';

process.env.MAX_QUESTIONS_PER_SESSION = '1';
process.env.MAX_LLM_CALLS_PER_DAY = '5';
process.env.MAX_PDF_PAGES = '2';
process.env.MAX_PDF_MB = '1';
process.env.RETRIEVAL_MIN_SCORE = '0.40';

/* les 23 codes stables documentés dans le contrat d'API */
const CONTRACT_CODES = [
  'SESSION_MISSING',
  'SESSION_INVALID',
  'SESSION_NOT_FOUND',
  'SESSION_EXPIRED',
  'SESSION_QUESTION_LIMIT',
  'DAILY_LLM_LIMIT',
  'IP_RATE_LIMIT_SESSION_CREATE',
  'IP_RATE_LIMIT_DOCUMENT_UPLOAD',
  'FILE_MISSING',
  'FILE_TOO_LARGE',
  'FILE_NOT_PDF',
  'SESSION_DOCUMENT_LIMIT',
  'PDF_TOO_MANY_PAGES',
  'PDF_NO_TEXT',
  'PDF_UNREADABLE',
  'QUESTION_EMPTY',
  'QUESTION_TOO_LONG',
  'DOCUMENT_INVALID',
  'DOCUMENT_NOT_FOUND',
  'DOCUMENT_FORBIDDEN',
  'LLM_UNAVAILABLE',
  'LLM_RATE_LIMITED',
  'INTERNAL_ERROR',
] as const;

const VECTOR = [1, ...Array(1023).fill(0)];
const VECTOR_LITERAL = `[${VECTOR.join(',')}]`;
const MAX_LLM_CALLS = 5;

/* tourne sur la base de test (.env.test), avec un faux modèle d'embeddings et un faux LLM */
describe('Codes d’erreur du contrat (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let sessions: SessionsService;
  let rateLimit: IpRateLimitService;
  const createdSessions: string[] = [];
  const createdExampleIds: string[] = [];
  const usedIps = new Set<string>();
  const sessionIps = new Map<string, string>();
  const coveredCodes = new Set<string>();
  let exampleDocId: string;
  const generate = vi.fn<(messages: LlmMessage[]) => Promise<string>>();

  const randomIp = () =>
    `198.51.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;

  const newSession = async () => {
    const { sessionId } = await sessions.create();
    createdSessions.push(sessionId);
    const ip = randomIp();
    sessionIps.set(sessionId, ip);
    usedIps.add(ip);
    return sessionId;
  };

  const ipFor = (sessionId: string) => sessionIps.get(sessionId) ?? '127.0.0.1';

  const setDailyUsed = async (count: number) => {
    await db.query(
      `INSERT INTO daily_llm_usage (utc_day, call_count)
       VALUES ((now() AT TIME ZONE 'UTC')::date, $1)
       ON CONFLICT (utc_day) DO UPDATE SET call_count = $1`,
      [count],
    );
  };

  const expectError = (
    res: { status: number; body: Record<string, unknown> },
    status: number,
    code: string,
  ) => {
    expect(res.status).toBe(status);
    expect(res.body).toEqual({
      statusCode: status,
      message: expect.any(String),
      code,
    });
    coveredCodes.add(code);
  };

  const ask = (sessionId: string, body: Record<string, unknown>) =>
    request(app.getHttpServer())
      .post('/questions')
      .set('X-Session-Id', sessionId)
      .send(body);

  const upload = (sessionId: string, file: Buffer, name = 'document.pdf') =>
    request(app.getHttpServer())
      .post('/documents')
      .set('X-Session-Id', sessionId)
      .set('X-Forwarded-For', ipFor(sessionId))
      .attach('file', file, { filename: name, contentType: 'application/pdf' });

  beforeAll(async () => {
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EmbeddingsService)
      .useValue({
        onModuleInit: vi.fn(),
        embed: vi.fn(async () => VECTOR),
        embedMany: vi.fn(async (texts: string[]) =>
          texts.map(() => VECTOR),
        ),
      })
      .overrideProvider(LLM_PROVIDER)
      .useValue({ generate })
      .compile();

    app = moduleRef.createNestApplication();
    configureHttpApp(app);
    await app.init();

    db = app.get(DataSource);
    sessions = app.get(SessionsService);
    rateLimit = app.get(IpRateLimitService);

    await db.query('DELETE FROM daily_llm_usage');

    const [example] = await db.query<{ id: string }[]>(
      `INSERT INTO documents (title, is_example, page_count)
       VALUES ('Contrat e2e', true, 1) RETURNING id`,
    );
    exampleDocId = example.id;
    createdExampleIds.push(example.id);
    await db.query(
      `INSERT INTO chunks (document_id, content, page, position, embedding)
       VALUES ($1, $2, 1, 0, $3::vector)`,
      [
        exampleDocId,
        'La photosynthèse transforme l’énergie lumineuse dans les chloroplastes.',
        VECTOR_LITERAL,
      ],
    );
  });

  beforeEach(async () => {
    await setDailyUsed(0);
    generate.mockReset().mockResolvedValue('Réponse de test [1].');
  });

  afterAll(async () => {
    if (createdSessions.length)
      await db.query('DELETE FROM sessions WHERE id = ANY($1)', [
        createdSessions,
      ]);
    if (createdExampleIds.length)
      await db.query('DELETE FROM documents WHERE id = ANY($1)', [
        createdExampleIds,
      ]);
    if (usedIps.size) {
      const utcDay = new Date().toISOString().slice(0, 10);
      const hashes = [...usedIps].map((ip) => rateLimit.hashIp(ip, utcDay));
      await db.query('DELETE FROM ip_rate_limits WHERE ip_hash = ANY($1)', [
        hashes,
      ]);
    }
    await db.query('DELETE FROM daily_llm_usage');
    await app.close();
  });

  it('SESSION_MISSING (401)', async () => {
    const res = await request(app.getHttpServer())
      .get('/sessions/current')
      .expect(401);
    expectError(res, 401, 'SESSION_MISSING');
  });

  it('SESSION_INVALID (401)', async () => {
    const res = await request(app.getHttpServer())
      .get('/sessions/current')
      .set('X-Session-Id', 'pas-un-uuid')
      .expect(401);
    expectError(res, 401, 'SESSION_INVALID');
  });

  it('SESSION_NOT_FOUND (401)', async () => {
    const res = await request(app.getHttpServer())
      .get('/sessions/current')
      .set('X-Session-Id', '00000000-0000-4000-8000-000000000001')
      .expect(401);
    expectError(res, 401, 'SESSION_NOT_FOUND');
  });

  it('SESSION_EXPIRED (401)', async () => {
    const sessionId = await newSession();
    await db.query(
      `UPDATE sessions SET created_at = now() - interval '25 hours' WHERE id = $1`,
      [sessionId],
    );
    const res = await request(app.getHttpServer())
      .get('/sessions/current')
      .set('X-Session-Id', sessionId)
      .expect(401);
    expectError(res, 401, 'SESSION_EXPIRED');
  });

  it('IP_RATE_LIMIT_SESSION_CREATE (429)', async () => {
    const ip = randomIp();
    usedIps.add(ip);
    const server = app.getHttpServer();
    for (let i = 0; i < SESSION_CREATE_LIMIT; i++) {
      const created = await request(server)
        .post('/sessions')
        .set('X-Forwarded-For', ip)
        .expect(201);
      createdSessions.push(created.body.sessionId as string);
    }
    const res = await request(server)
      .post('/sessions')
      .set('X-Forwarded-For', ip)
      .expect(429);
    expectError(res, 429, 'IP_RATE_LIMIT_SESSION_CREATE');
  });

  it('IP_RATE_LIMIT_DOCUMENT_UPLOAD (429)', async () => {
    const sessionId = await newSession();
    const ip = ipFor(sessionId);
    const fake = Buffer.from(
      "Ceci n'est pas un PDF, mais le rate-limit compte la tentative.\n".repeat(5),
    );
    const send = () =>
      request(app.getHttpServer())
        .post('/documents')
        .set('X-Session-Id', sessionId)
        .set('X-Forwarded-For', ip)
        .attach('file', fake, { filename: 'faux.pdf', contentType: 'application/pdf' });

    for (let i = 0; i < DOCUMENT_UPLOAD_LIMIT; i++) {
      const res = await send().expect(415);
      expectError(res, 415, 'FILE_NOT_PDF');
    }
    const refused = await send().expect(429);
    expectError(refused, 429, 'IP_RATE_LIMIT_DOCUMENT_UPLOAD');
  });

  it('FILE_MISSING (400)', async () => {
    const sessionId = await newSession();
    const res = await request(app.getHttpServer())
      .post('/documents')
      .set('X-Session-Id', sessionId)
      .set('X-Forwarded-For', ipFor(sessionId))
      .expect(400);
    expectError(res, 400, 'FILE_MISSING');
  });

  it('FILE_TOO_LARGE (413)', async () => {
    const sessionId = await newSession();
    const big = Buffer.concat([
      Buffer.from('%PDF-1.7\n'),
      Buffer.alloc(1.5 * 1024 * 1024, 'a'),
    ]);
    const res = await upload(sessionId, big).expect(413);
    expectError(res, 413, 'FILE_TOO_LARGE');
  });

  it('FILE_NOT_PDF (415)', async () => {
    const sessionId = await newSession();
    const fake = Buffer.from(
      'Ceci est un simple fichier texte, pas un PDF.\n'.repeat(20),
    );
    const res = await upload(sessionId, fake, 'faux.pdf').expect(415);
    expectError(res, 415, 'FILE_NOT_PDF');
  });

  it('PDF_TOO_MANY_PAGES (422)', async () => {
    const sessionId = await newSession();
    const pdf = await makePdf([
      frenchPage(1, 50),
      frenchPage(2, 50),
      frenchPage(3, 50),
    ]);
    const res = await upload(sessionId, pdf).expect(422);
    expectError(res, 422, 'PDF_TOO_MANY_PAGES');
  });

  it('PDF_NO_TEXT (422)', async () => {
    const sessionId = await newSession();
    const pdf = await makeImageOnlyPdf(1);
    const res = await upload(sessionId, pdf).expect(422);
    expectError(res, 422, 'PDF_NO_TEXT');
  });

  it('PDF_UNREADABLE (422)', async () => {
    const sessionId = await newSession();
    const broken = Buffer.from('%PDF-1.7\n' + 'nimporte quoi '.repeat(200));
    const res = await upload(sessionId, broken).expect(422);
    expectError(res, 422, 'PDF_UNREADABLE');
  });

  it('SESSION_DOCUMENT_LIMIT (403)', async () => {
    const sessionId = await newSession();
    const pdf = await makePdf([frenchPage(1, 150)]);
    await upload(sessionId, pdf).expect(201);
    await upload(sessionId, pdf).expect(201);
    await upload(sessionId, pdf).expect(201);
    const res = await upload(sessionId, pdf).expect(403);
    expectError(res, 403, 'SESSION_DOCUMENT_LIMIT');
  });

  it('QUESTION_EMPTY (400)', async () => {
    const sessionId = await newSession();
    const res = await ask(sessionId, {
      documentId: exampleDocId,
      question: '   ',
    }).expect(400);
    expectError(res, 400, 'QUESTION_EMPTY');
    expect(res.body.message).toBe('La question ne peut pas être vide');
  });

  it('QUESTION_TOO_LONG (400)', async () => {
    const sessionId = await newSession();
    const res = await ask(sessionId, {
      documentId: exampleDocId,
      question: 'a'.repeat(MAX_QUESTION_CHARS + 1),
    }).expect(400);
    expectError(res, 400, 'QUESTION_TOO_LONG');
    expect(res.body.message).toBe(
      `La question ne doit pas dépasser ${MAX_QUESTION_CHARS} caractères`,
    );
  });

  it('DOCUMENT_INVALID (400)', async () => {
    const sessionId = await newSession();
    const res = await ask(sessionId, {
      documentId: 'pas-un-uuid',
      question: 'Question valide ?',
    }).expect(400);
    expectError(res, 400, 'DOCUMENT_INVALID');
    expect(res.body.message).toBe('Identifiant de document invalide');
  });

  it('tout autre cas de validation renvoie aussi un code stable', async () => {
    const sessionId = await newSession();
    const cases = [
      {
        body: { documentId: exampleDocId },
        expectedCode: 'QUESTION_INVALID',
      },
      {
        body: { question: 'Question valide ?' },
        expectedCode: 'DOCUMENT_INVALID',
      },
      {
        body: { documentId: exampleDocId, question: 42 },
        expectedCode: 'QUESTION_INVALID',
      },
      {
        body: { documentId: 42, question: 'Question valide ?' },
        expectedCode: 'DOCUMENT_INVALID',
      },
    ];

    for (const item of cases) {
      const res = await ask(sessionId, item.body).expect(400);
      expect(res.body).toMatchObject({
        statusCode: 400,
        code: item.expectedCode,
      });
      expect(typeof res.body.message).toBe('string');
    }

    const malformed = await request(app.getHttpServer())
      .post('/questions')
      .set('X-Session-Id', sessionId)
      .set('Content-Type', 'application/json')
      .send('{"documentId": ')
      .expect(400);
    expect(malformed.body).toMatchObject({
      statusCode: 400,
      code: 'BAD_REQUEST',
    });
    expect(typeof malformed.body.message).toBe('string');
  });

  it('DOCUMENT_NOT_FOUND (404)', async () => {
    const sessionId = await newSession();
    const res = await ask(sessionId, {
      documentId: '00000000-0000-4000-8000-000000000002',
      question: 'Question valide ?',
    }).expect(404);
    expectError(res, 404, 'DOCUMENT_NOT_FOUND');
  });

  it('DOCUMENT_FORBIDDEN (403)', async () => {
    const owner = await newSession();
    const [doc] = await db.query<{ id: string }[]>(
      `INSERT INTO documents (session_id, title, is_example, page_count)
       VALUES ($1, 'Document privé', false, 1) RETURNING id`,
      [owner],
    );
    const sessionId = await newSession();
    const res = await ask(sessionId, {
      documentId: doc.id,
      question: 'Question valide ?',
    }).expect(403);
    expectError(res, 403, 'DOCUMENT_FORBIDDEN');
  });

  it('SESSION_QUESTION_LIMIT (429)', async () => {
    const sessionId = await newSession();
    await ask(sessionId, {
      documentId: exampleDocId,
      question: 'Question valide ?',
    }).expect(201);
    const res = await ask(sessionId, {
      documentId: exampleDocId,
      question: 'Deuxième question ?',
    }).expect(429);
    expectError(res, 429, 'SESSION_QUESTION_LIMIT');
  });

  it('DAILY_LLM_LIMIT (429)', async () => {
    await setDailyUsed(MAX_LLM_CALLS);
    const sessionId = await newSession();
    const res = await ask(sessionId, {
      documentId: exampleDocId,
      question: 'Question valide ?',
    }).expect(429);
    expectError(res, 429, 'DAILY_LLM_LIMIT');
    await setDailyUsed(0);
  });

  it('LLM_UNAVAILABLE (503)', async () => {
    const sessionId = await newSession();
    generate.mockRejectedValueOnce(new LlmUnavailableError());
    const res = await ask(sessionId, {
      documentId: exampleDocId,
      question: 'Question valide ?',
    }).expect(503);
    expectError(res, 503, 'LLM_UNAVAILABLE');
  });

  it('LLM_RATE_LIMITED (429)', async () => {
    const sessionId = await newSession();
    generate.mockRejectedValueOnce(new LlmRateLimitedError());
    const res = await ask(sessionId, {
      documentId: exampleDocId,
      question: 'Question valide ?',
    }).expect(429);
    expectError(res, 429, 'LLM_RATE_LIMITED');
  });

  it('INTERNAL_ERROR (500)', async () => {
    const sessionId = await newSession();
    generate.mockRejectedValueOnce(new Error('détail interne à ne pas fuiter'));
    const res = await ask(sessionId, {
      documentId: exampleDocId,
      question: 'Question valide ?',
    }).expect(500);
    expectError(res, 500, 'INTERNAL_ERROR');
    expect(res.body.message).toBe('Erreur interne du serveur');
  });

  it('les 23 codes du contrat sont tous couverts par les tests', () => {
    expect([...coveredCodes].sort()).toEqual([...CONTRACT_CODES].sort());
    expect(coveredCodes.size).toBe(23);
  });
});
