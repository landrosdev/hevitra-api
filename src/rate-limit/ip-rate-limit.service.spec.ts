import type { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { DataSource } from 'typeorm';
import { IpRateLimitService } from './ip-rate-limit.service.js';
import type { RateLimitPolicy } from './rate-limit.types.js';

interface FakeRow {
  action: string;
  ipHash: string;
  createdAt: Date;
}

/* faux DataSource simulant ip_rate_limits : même SQL, mêmes paramètres, fenêtre glissante calculée sur l'horloge (système) du test */
function createFakeDataSource() {
  const rows: FakeRow[] = [];

  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    const now = new Date();

    if (sql.includes('SELECT to_char'))
      return [{ utc_day: now.toISOString().slice(0, 10) }];
    if (sql.includes('pg_advisory_xact_lock')) return [];
    if (sql.includes('DELETE FROM ip_rate_limits')) {
      const cutoff = now.getTime() - 24 * 3600_000;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i].createdAt.getTime() <= cutoff) rows.splice(i, 1);
      }
      return [];
    }
    if (sql.includes('SELECT created_at FROM ip_rate_limits')) {
      const [action, ipHash, windowMs] = params as [string, string, string];
      return rows
        .filter(
          (r) =>
            r.action === action &&
            r.ipHash === ipHash &&
            r.createdAt.getTime() > now.getTime() - Number(windowMs),
        )
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map((r) => ({ created_at: r.createdAt }));
    }
    if (sql.includes('INSERT INTO ip_rate_limits')) {
      rows.push({
        action: String(params?.[0]),
        ipHash: String(params?.[1]),
        createdAt: now,
      });
      return [];
    }
    throw new Error('Requête non simulée par le faux rate-limit');
  });

  return {
    rows,
    query,
    transaction: vi.fn(
      async (fn: (m: { query: typeof query }) => Promise<unknown>) =>
        fn({ query }),
    ),
  };
}

function makeService(secret: string | null = 'secret-de-test') {
  const fake = createFakeDataSource();
  const config = {
    get: (key: string) =>
      key === 'RATE_LIMIT_SECRET'
        ? (secret ?? undefined)
        : 'postgresql://user:pass@db-fake/db',
  } as unknown as ConfigService;
  return {
    fake,
    service: new IpRateLimitService(fake as unknown as DataSource, config),
  };
}

const POLICY: RateLimitPolicy = {
  action: 'test',
  limit: 2,
  windowMs: 1000,
  message: 'Trop de requêtes',
};

function fakeRequest(
  headers: Record<string, string>,
  ip = '127.0.0.1',
): Request {
  return {
    header: (name: string) => headers[name.toLowerCase()],
    ip,
    socket: { remoteAddress: ip },
  } as unknown as Request;
}

describe('IpRateLimitService (base, fenêtre glissante)', () => {
  const savedVercel = process.env.VERCEL;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-12T10:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    if (savedVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = savedVercel;
  });

  it('autorise jusqu’à la limite puis refuse avec un délai, sans bloquer les autres IP', async () => {
    const { service } = makeService();

    expect((await service.consume('203.0.113.1', POLICY)).allowed).toBe(true);
    expect((await service.consume('203.0.113.1', POLICY)).allowed).toBe(true);

    const refused = await service.consume('203.0.113.1', POLICY);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    expect((await service.consume('203.0.113.2', POLICY)).allowed).toBe(true);
    /* les actions sont indépendantes */
    expect(
      (await service.consume('203.0.113.1', { ...POLICY, action: 'autre' }))
        .allowed,
    ).toBe(true);
  });

  it('fenêtre glissante : chaque tentative redevient permise quand la plus ancienne sort de la fenêtre', async () => {
    const { service } = makeService();

    await service.consume('203.0.113.1', POLICY);
    vi.setSystemTime(new Date('2026-12-12T10:00:00.400Z'));
    await service.consume('203.0.113.1', POLICY);
    expect((await service.consume('203.0.113.1', POLICY)).allowed).toBe(false);

    /* 1,001 s après la première tentative : elle est sortie de la fenêtre de 1 s */
    vi.setSystemTime(new Date('2026-12-12T10:00:01.001Z'));
    expect((await service.consume('203.0.113.1', POLICY)).allowed).toBe(true);
  });

  it('ne stocke jamais l’IP brute : hachage hexadécimal avec sel quotidien', async () => {
    const { service, fake } = makeService();
    const ip = '203.0.113.42';

    await service.consume(ip, POLICY);
    const stored = fake.rows[0];
    expect(stored.ipHash).not.toContain(ip);
    expect(stored.ipHash).toMatch(/^[0-9a-f]{64}$/);

    /* même IP, même jour : même hachage (les requêtes de la même IP comptent ensemble) */
    expect(service.hashIp(ip, '2026-12-12')).toBe(stored.ipHash);

    /* lendemain UTC : sel différent, hachage différent (les anciennes lignes deviennent orphelines puis sont purgées) */
    vi.setSystemTime(new Date('2026-12-13T00:00:01.000Z'));
    expect(service.hashIp(ip, '2026-12-13')).not.toBe(stored.ipHash);

    /* secret différent : hachage différent */
    const { service: other } = makeService('autre-secret');
    vi.setSystemTime(new Date('2026-12-12T10:00:00.000Z'));
    expect(other.hashIp(ip, '2026-12-12')).not.toBe(stored.ipHash);
  });

  it('refuse de démarrer sans RATE_LIMIT_SECRET (aucun repli sur DATABASE_URL)', () => {
    expect(() => makeService(null)).toThrow('RATE_LIMIT_SECRET manquant');
  });

  it('lit l’IP derrière Vercel depuis x-vercel-forwarded-for, en-tête de la plateforme', () => {
    const { service } = makeService();
    process.env.VERCEL = '1';

    const req = fakeRequest(
      {
        'x-vercel-forwarded-for': '203.0.113.9, 10.0.0.1',
        'x-forwarded-for': '6.6.6.6',
      },
      '127.0.0.1',
    );
    expect(service.extractClientIp(req)).toBe('203.0.113.9');
  });

  it('hors Vercel, utilise req.ip (X-Forwarded-For uniquement via trust proxy) et ignore les en-têtes forgés', () => {
    const { service } = makeService();
    delete process.env.VERCEL;

    const req = fakeRequest(
      { 'x-vercel-forwarded-for': '6.6.6.6', 'x-forwarded-for': '6.6.6.6' },
      '198.51.100.2',
    );
    expect(service.extractClientIp(req)).toBe('198.51.100.2');
  });
});
