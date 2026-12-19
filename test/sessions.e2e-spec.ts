import { HttpException, type INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { EmbeddingsService } from '../src/embeddings/embeddings.service.js';
import { IpRateLimitService } from '../src/rate-limit/ip-rate-limit.service.js';
import { SESSION_CREATE_LIMIT as CREATE_LIMIT } from '../src/sessions/session.types.js';
import { SessionsService } from '../src/sessions/sessions.service.js';
import { configureHttpApp } from './helpers/http-app.js';

/* valeur de test : les variables d'environnement passent avant .env */
const MAX = 3;
process.env.MAX_QUESTIONS_PER_SESSION = String(MAX);

/* tourne sur la base de test (.env.test) : chaque session créée ici est supprimée à la fin, ainsi que les lignes de rate-limit des IP utilisées */
describe('Sessions (e2e)', () => {
  let app: INestApplication;
  let sessions: SessionsService;
  let rateLimit: IpRateLimitService;
  let db: DataSource;
  const created: string[] = [];
  const usedIps: string[] = [];
  /* IP aléatoire par run : le rate-limit est en base et persiste 15 minutes entre deux lancements */
  const randomIp = () =>
    `198.51.${1 + Math.floor(Math.random() * 250)}.${1 + Math.floor(Math.random() * 250)}`;

  const newSession = async () => {
    const view = await sessions.create();
    created.push(view.sessionId);
    return view.sessionId;
  };

  beforeAll(async () => {
    const { AppModule } = await import('../src/app.module.js');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      /* pas besoin du vrai modèle d'embeddings ici */
      .overrideProvider(EmbeddingsService)
      .useValue({ onModuleInit: vi.fn(), embed: vi.fn() })
      .compile();

    app = moduleRef.createNestApplication<NestExpressApplication>();
    configureHttpApp(app);
    await app.init();
    sessions = app.get(SessionsService);
    rateLimit = app.get(IpRateLimitService);
    db = app.get(DataSource);
  });

  afterAll(async () => {
    if (created.length)
      await db.query('DELETE FROM sessions WHERE id = ANY($1)', [created]);
    if (usedIps.length) {
      const utcDay = new Date().toISOString().slice(0, 10);
      const hashes = usedIps.map((ip) => rateLimit.hashIp(ip, utcDay));
      await db.query('DELETE FROM ip_rate_limits WHERE ip_hash = ANY($1)', [
        hashes,
      ]);
    }
    await app.close();
  });

  it('POST /sessions crée une session avec toutes ses questions', async () => {
    const ip = randomIp();
    usedIps.push(ip);
    const res = await request(app.getHttpServer())
      .post('/sessions')
      .set('X-Forwarded-For', ip)
      .expect(201);
    created.push(res.body.sessionId);

    expect(res.body.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.remainingQuestions).toBe(MAX);
  });

  it("accepte les questions jusqu'à la limite puis refuse la suivante proprement", async () => {
    const id = await newSession();

    expect(await sessions.consumeQuestion(id)).toBe(2);
    expect(await sessions.consumeQuestion(id)).toBe(1);
    expect(await sessions.consumeQuestion(id)).toBe(0);

    const error = await sessions.consumeQuestion(id).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(429);
    expect((error as HttpException).message).toBe(
      `Limite de ${MAX} questions atteinte pour cette session`,
    );

    const res = await request(app.getHttpServer())
      .get('/sessions/current')
      .set('X-Session-Id', id)
      .expect(200);
    expect(res.body.remainingQuestions).toBe(0);
  });

  it('deux requêtes simultanées pour la dernière question : une seule passe', async () => {
    for (let round = 0; round < 5; round++) {
      const id = await newSession();
      await db.query('UPDATE sessions SET question_count = $2 WHERE id = $1', [
        id,
        MAX - 1,
      ]);

      const results = await Promise.allSettled([
        sessions.consumeQuestion(id),
        sessions.consumeQuestion(id),
      ]);

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
      const [{ question_count }] = await db.query(
        'SELECT question_count FROM sessions WHERE id = $1',
        [id],
      );
      expect(question_count).toBe(MAX);
    }
  });

  it('dix requêtes simultanées avec 3 questions restantes : exactement 3 passent', async () => {
    const id = await newSession();
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => sessions.consumeQuestion(id)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(MAX);
  });

  it('rend la question à la session si le LLM échoue', async () => {
    const id = await newSession();
    await sessions.consumeQuestion(id);
    await sessions.refundQuestion(id);

    const res = await request(app.getHttpServer())
      .get('/sessions/current')
      .set('X-Session-Id', id)
      .expect(200);
    expect(res.body.remainingQuestions).toBe(MAX);
  });

  it('refuse une session de plus de 24 h', async () => {
    const id = await newSession();
    await db.query(
      `UPDATE sessions SET created_at = now() - interval '25 hours' WHERE id = $1`,
      [id],
    );

    const res = await request(app.getHttpServer())
      .get('/sessions/current')
      .set('X-Session-Id', id)
      .expect(401);
    expect(res.body.message).toBe(
      'Session inconnue ou expirée (plus de 24 h) : crée une nouvelle session',
    );
    expect(res.body.code).toBe('SESSION_EXPIRED');
    await expect(sessions.consumeQuestion(id)).rejects.toThrow();
  });

  it('refuse un en-tête absent, mal formé ou inconnu', async () => {
    const server = app.getHttpServer();
    const missing = await request(server).get('/sessions/current').expect(401);
    expect(missing.body.message).toContain('X-Session-Id manquant');
    expect(missing.body.code).toBe('SESSION_MISSING');
    const invalid = await request(server)
      .get('/sessions/current')
      .set('X-Session-Id', 'pas-un-uuid')
      .expect(401);
    expect(invalid.body.code).toBe('SESSION_INVALID');
    const unknown = await request(server)
      .get('/sessions/current')
      .set('X-Session-Id', '00000000-0000-4000-8000-000000000000')
      .expect(401);
    expect(unknown.body.code).toBe('SESSION_NOT_FOUND');
  });

  it('refuse les créations au-delà du plafond par IP, sans bloquer les autres IP', async () => {
    const server = app.getHttpServer();
    /* le client ajoute une fausse IP à gauche : seule l'IP ajoutée par le proxy (à droite) compte */
    const post = (ip: string) =>
      request(server)
        .post('/sessions')
        .set('X-Forwarded-For', `6.6.6.6, ${ip}`);

    const blockedIp = randomIp();
    const otherIp = randomIp();
    usedIps.push(blockedIp, otherIp);
    for (let i = 0; i < CREATE_LIMIT; i++) {
      const res = await post(blockedIp).expect(201);
      created.push(res.body.sessionId);
    }
    const refused = await post(blockedIp).expect(429);
    expect(refused.headers['retry-after']).toBeDefined();
    expect(refused.body.code).toBe('IP_RATE_LIMIT_SESSION_CREATE');

    const other = await post(otherIp).expect(201);
    created.push(other.body.sessionId);
  });

  it('supprime les sessions expirées (et leurs documents) à chaque création', async () => {
    const id = await newSession();
    await db.query(
      `INSERT INTO documents (session_id, title) VALUES ($1, 'vieux pdf')`,
      [id],
    );
    await db.query(
      `UPDATE sessions SET created_at = now() - interval '25 hours' WHERE id = $1`,
      [id],
    );

    await newSession();

    const left = await db.query('SELECT 1 FROM sessions WHERE id = $1', [id]);
    const docs = await db.query(
      'SELECT 1 FROM documents WHERE session_id = $1',
      [id],
    );
    expect(left).toHaveLength(0);
    expect(docs).toHaveLength(0);
  });
});
