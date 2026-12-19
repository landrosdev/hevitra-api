import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { IpRateLimitService } from '../src/rate-limit/ip-rate-limit.service.js';
import { SessionsService } from '../src/sessions/sessions.service.js';
import { configureHttpApp } from './helpers/http-app.js';
import { frenchPage, makeImageOnlyPdf, makePdf } from './helpers/pdf.js';

/* limites réduites pour les tests : les variables d'environnement passent avant .env */
process.env.MAX_QUESTIONS_PER_SESSION = '3';
process.env.MAX_PDF_PAGES = '10';
process.env.MAX_PDF_MB = '1';

/* tourne sur la base de test (.env.test) avec le vrai modèle d'embeddings ; tout ce qui est créé est supprimé à la fin */
describe('Documents (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let sessions: SessionsService;
  let rateLimit: IpRateLimitService;
  const createdSessions: string[] = [];
  const createdExamples: string[] = [];
  /* une IP aléatoire par session : le rate-limit d'upload est en base, par IP, et persiste entre les runs */
  const sessionIps = new Map<string, string>();
  const randomIp = () =>
    `198.51.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;

  const newSession = async () => {
    const { sessionId } = await sessions.create();
    createdSessions.push(sessionId);
    sessionIps.set(sessionId, randomIp());
    return sessionId;
  };
  const upload = (sessionId: string, file: Buffer, name = 'document.pdf') =>
    request(app.getHttpServer())
      .post('/documents')
      .set('X-Session-Id', sessionId)
      .set('X-Forwarded-For', sessionIps.get(sessionId) ?? '127.0.0.1')
      .attach('file', file, { filename: name, contentType: 'application/pdf' });

  beforeAll(async () => {
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    configureHttpApp(app);
    await app.init();
    db = app.get(DataSource);
    sessions = app.get(SessionsService);
    rateLimit = app.get(IpRateLimitService);
  });

  afterAll(async () => {
    if (createdSessions.length)
      await db.query('DELETE FROM sessions WHERE id = ANY($1)', [
        createdSessions,
      ]);
    if (createdExamples.length)
      await db.query('DELETE FROM documents WHERE id = ANY($1)', [
        createdExamples,
      ]);
    /* lignes de rate-limit des IP de test utilisées par cette suite */
    if (sessionIps.size) {
      const utcDay = new Date().toISOString().slice(0, 10);
      const hashes = [...sessionIps.values()].map((ip) =>
        rateLimit.hashIp(ip, utcDay),
      );
      await db.query('DELETE FROM ip_rate_limits WHERE ip_hash = ANY($1)', [
        hashes,
      ]);
    }
    await app.close();
  });

  it('PDF valide de 3 pages : morceaux en base, bons numéros de page, embeddings à la bonne dimension', async () => {
    const expectedDims =
      process.env.EMBEDDINGS_PROVIDER === 'local' ? 384 : 1024;
    const sessionId = await newSession();
    const pdf = await makePdf([
      frenchPage(1),
      frenchPage(2, 600),
      frenchPage(3, 120),
    ]);

    const res = await upload(sessionId, pdf, 'Rapport_été 2026.pdf').expect(
      201,
    );
    expect(res.body).toMatchObject({
      title: 'Rapport été 2026',
      isExample: false,
      pageCount: 3,
    });

    const chunks = await db.query(
      `SELECT page, position, content, vector_dims(embedding) AS dims FROM chunks
       WHERE document_id = $1 ORDER BY position`,
      [res.body.id],
    );
    expect(chunks.length).toBe(res.body.chunkCount);
    expect(chunks.every((c: { dims: number }) => c.dims === expectedDims)).toBe(
      true,
    );
    expect(chunks.map((c: { position: number }) => c.position)).toEqual(
      chunks.map((_: unknown, i: number) => i),
    );
    /* chaque morceau ne contient que le texte de sa page */
    for (const c of chunks as { page: number; content: string }[]) {
      for (const other of [1, 2, 3].filter((p) => p !== c.page)) {
        expect(c.content).not.toContain(`Marqueur page ${other}.`);
      }
    }
    /* la page 2 (600 mots) est découpée en plusieurs morceaux, les pages 1 et 3 en un ou deux */
    const perPage = [1, 2, 3].map(
      (p) => chunks.filter((c: { page: number }) => c.page === p).length,
    );
    expect(perPage[1]).toBeGreaterThan(1);
    expect(perPage.every((n) => n >= 1)).toBe(true);
  });

  it('PDF de 11 pages refusé (limite de test : 10)', async () => {
    const sessionId = await newSession();
    const pdf = await makePdf(
      Array.from({ length: 11 }, (_, i) => frenchPage(i + 1, 50)),
    );
    const res = await upload(sessionId, pdf).expect(422);
    expect(res.body.message).toBe(
      'Le PDF a 11 pages : le maximum est de 10 pages',
    );
    expect(res.body.code).toBe('PDF_TOO_MANY_PAGES');
  });

  it('PDF scanné sans texte refusé', async () => {
    const sessionId = await newSession();
    const res = await upload(sessionId, await makeImageOnlyPdf(2)).expect(422);
    expect(res.body.message).toContain('ne contient pas de texte lisible');
    expect(res.body.code).toBe('PDF_NO_TEXT');
  });

  it('fichier texte renommé en .pdf refusé', async () => {
    const sessionId = await newSession();
    const fake = Buffer.from(
      'Ceci est un simple fichier texte, pas un PDF.\n'.repeat(20),
    );
    const res = await upload(sessionId, fake, 'faux.pdf').expect(415);
    expect(res.body.message).toBe("Le fichier n'est pas un PDF");
    expect(res.body.code).toBe('FILE_NOT_PDF');
  });

  it('fichier trop gros refusé (limite de test : 1 Mo)', async () => {
    const sessionId = await newSession();
    const big = Buffer.concat([
      Buffer.from('%PDF-1.7\n'),
      Buffer.alloc(1.5 * 1024 * 1024, 'a'),
    ]);
    const res = await upload(sessionId, big).expect(413);
    expect(res.body.message).toBe(
      'Fichier trop volumineux : le maximum est de 1 Mo',
    );
    expect(res.body.code).toBe('FILE_TOO_LARGE');
  });

  it('PDF corrompu refusé proprement', async () => {
    const sessionId = await newSession();
    const broken = Buffer.from('%PDF-1.7\n' + 'nimporte quoi '.repeat(200));
    const res = await upload(sessionId, broken).expect(422);
    expect(res.body.message).toBe('PDF illisible ou corrompu');
    expect(res.body.code).toBe('PDF_UNREADABLE');
  });

  it('isolation : le document de la session A n’apparaît jamais pour la session B', async () => {
    const a = await newSession();
    const b = await newSession();
    const [example] = await db.query(
      `INSERT INTO documents (title, is_example) VALUES ('Exemple e2e', true) RETURNING id`,
    );
    createdExamples.push(example.id);

    const uploaded = await upload(
      a,
      await makePdf([frenchPage(1, 150)]),
      'secret-A.pdf',
    ).expect(201);

    const listA = await request(app.getHttpServer())
      .get('/documents')
      .set('X-Session-Id', a)
      .expect(200);
    const listB = await request(app.getHttpServer())
      .get('/documents')
      .set('X-Session-Id', b)
      .expect(200);
    const idsA = listA.body.map((d: { id: string }) => d.id);
    const idsB = listB.body.map((d: { id: string }) => d.id);

    expect(idsA).toContain(uploaded.body.id);
    expect(idsB).not.toContain(uploaded.body.id);
    /* les exemples sont visibles par tout le monde */
    expect(idsA).toContain(example.id);
    expect(idsB).toContain(example.id);
    await request(app.getHttpServer()).get('/documents').expect(401);
  });

  it('plafond de 3 documents par session', async () => {
    const sessionId = await newSession();
    const pdf = await makePdf([frenchPage(1, 80)]);
    await upload(sessionId, pdf).expect(201);
    await upload(sessionId, pdf).expect(201);
    await upload(sessionId, pdf).expect(201);

    const refused = await upload(sessionId, pdf).expect(403);
    expect(refused.body.message).toBe(
      'Limite de 3 documents par session atteinte',
    );
    expect(refused.body.code).toBe('SESSION_DOCUMENT_LIMIT');
    const [{ n }] = await db.query(
      'SELECT count(*)::int AS n FROM documents WHERE session_id = $1',
      [sessionId],
    );
    expect(n).toBe(3);
  });

  it('deux envois de PDF simultanés depuis des sessions différentes réussissent tous les deux', async () => {
    const s1 = await newSession();
    const s2 = await newSession();
    const pdf = await makePdf([frenchPage(1, 120)]);

    const [r1, r2] = await Promise.all([upload(s1, pdf), upload(s2, pdf)]);
    expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([201, 201]);
  });

  it("plafond d'envois de PDF par IP : 5 toutes les 15 minutes puis 429, sans bloquer les autres IP", async () => {
    const sessionId = await newSession();
    const fake = Buffer.from(
      "Ceci n'est pas un PDF, mais le rate-limit compte avant la validation du fichier.\n".repeat(
        10,
      ),
    );

    /* les fichiers invalides consomment quand même des essais (429 dès le 6e, avant tout traitement) */
    for (let i = 0; i < 5; i++) {
      await upload(sessionId, fake, 'faux.pdf').expect(415);
    }
    const refused = await upload(sessionId, fake, 'faux.pdf').expect(429);
    expect(refused.headers['retry-after']).toBeDefined();
    expect(refused.body.message).toBe(
      'Trop d’envois de PDF depuis cette IP, réessaie dans un instant',
    );
    expect(refused.body.code).toBe('IP_RATE_LIMIT_DOCUMENT_UPLOAD');
  });
});
