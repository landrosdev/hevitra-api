import { HttpException, HttpStatus, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { CloudflareEmbeddingsProvider } from './cloudflare.provider.js';

const ACCOUNT_ID = 'cf_account_123';
const SECRET_TOKEN = 'cf_secret_token_xyz_987';
const SECRET_DOC_TEXT = 'Contenu confidentiel du document PDF';

describe('CloudflareEmbeddingsProvider', () => {
  let provider: CloudflareEmbeddingsProvider;
  const fetchMock = vi.fn();

  beforeEach(async () => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);

    const moduleRef = await Test.createTestingModule({
      providers: [
        CloudflareEmbeddingsProvider,
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              ({
                CLOUDFLARE_ACCOUNT_ID: ACCOUNT_ID,
                CLOUDFLARE_API_TOKEN: SECRET_TOKEN,
              })[key],
          },
        },
      ],
    }).compile();

    provider = moduleRef.get(CloudflareEmbeddingsProvider);
    Object.assign(provider, { timeoutMs: 40, retryDelayMs: 5, batchSize: 2 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('envoie les textes par lots sans préfixe query:/passage: et lit result.data', async () => {
    const v1 = Array.from({ length: 1024 }, () => 0.1);
    const v2 = Array.from({ length: 1024 }, () => 0.2);
    const v3 = Array.from({ length: 1024 }, () => 0.3);

    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, result: { shape: [2, 1024], data: [v1, v2] } }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, result: { shape: [1, 1024], data: [v3] } }), { status: 200 }),
      );

    const vectors = await provider.embedMany(['texte 1', 'texte 2', 'texte 3'], 'passage');

    expect(vectors).toEqual([v1, v2, v3]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT_ID}/ai/run/@cf/baai/bge-m3`);
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${SECRET_TOKEN}` });
    /* aucun préfixe query: / passage: ajouté pour bge-m3 */
    expect(JSON.parse(init.body as string)).toEqual({ text: ['texte 1', 'texte 2'] });
  });

  it('convertit une erreur 401/403 en 503 propre sans réessayer ni fuiter le jeton', async () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: false, errors: [{ message: `Bad token ${SECRET_TOKEN}` }] }), {
        status: 401,
      }),
    );

    await expect(provider.embed(SECRET_DOC_TEXT, 'query')).rejects.toThrow(ServiceUnavailableException);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const logged = errorSpy.mock.calls.flat().join(' ');
    expect(logged).not.toContain(SECRET_TOKEN);
    expect(logged).not.toContain(SECRET_DOC_TEXT);
    expect(logged).not.toContain('Bad token');
  });

  it('convertit une erreur 429 en HttpException 429 sans réessayer', async () => {
    const errorSpy = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(new Response('rate limit', { status: 429 }));

    const err = await provider.embed(SECRET_DOC_TEXT, 'query').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(errorSpy.mock.calls.flat().join(' ')).not.toContain(SECRET_TOKEN);
  });

  it('réessaie une seule fois sur erreur serveur 5xx puis réussit ou renvoie 503 propre', async () => {
    const warnSpy = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    const v1 = Array.from({ length: 1024 }, () => 0.5);

    fetchMock
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, result: { data: [v1] } }), { status: 200 }),
      );

    await expect(provider.embed('ok', 'query')).resolves.toEqual(v1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(warnSpy.mock.calls.flat().join(' ')).not.toContain(SECRET_TOKEN);

    fetchMock.mockResolvedValue(new Response('server down', { status: 503 }));
    await expect(provider.embed('ok', 'query')).rejects.toThrow(ServiceUnavailableException);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('rejette une réponse incomplète ou mal formée de Cloudflare', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ success: true, result: { data: [] } }), { status: 200 }),
    );

    await expect(provider.embed('texte', 'query')).rejects.toThrow(ServiceUnavailableException);
  });
});
