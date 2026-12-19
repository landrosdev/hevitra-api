import {
  Global,
  HttpException,
  HttpStatus,
  Logger,
  Module,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { createFakeQuotaDataSource } from '../../test/helpers/fake-quota-data-source.js';
import { envSchema } from '../config/env.schema.js';
import { LlmQuotaService } from './llm-quota.service.js';
import { LlmModule } from './llm.module.js';
import {
  LLM_PROVIDER,
  type LlmMessage,
  type LlmProvider,
} from './llm.types.js';
import { OpenRouterLlmProvider } from './openrouter.provider.js';
import { LlmRateLimitedError, LlmUnavailableError } from '../http/errors.js';

const SECRET_KEY = 'sk-or-v1-secret-test-key-99999';

/* DataSource global factice : dans l'app réelle, TypeOrmModule.forRoot expose le DataSource partout, ce que LlmModule suppose */
@Global()
@Module({
  providers: [{ provide: DataSource, useValue: createFakeQuotaDataSource() }],
  exports: [DataSource],
})
class FakeDataSourceModule {}
const SECRET_PROMPT = 'Passage confidentiel du document client abc';
const MESSAGES: LlmMessage[] = [
  { role: 'system', content: 'Consignes strictes' },
  { role: 'user', content: SECRET_PROMPT },
];

function createProviderWithConfig(
  values: Record<string, unknown>,
  maxCallsPerDay = 40,
) {
  return Test.createTestingModule({
    providers: [
      OpenRouterLlmProvider,
      LlmQuotaService,
      /* quota en base : faux DataSource en mémoire, frais pour chaque module créé */
      { provide: DataSource, useValue: createFakeQuotaDataSource() },
      {
        provide: ConfigService,
        useValue: {
          get: (key: string) =>
            key === 'MAX_LLM_CALLS_PER_DAY' ? maxCallsPerDay : values[key],
        },
      },
    ],
  }).compile();
}

describe('OpenRouterLlmProvider', () => {
  let provider: OpenRouterLlmProvider;
  const fetchMock = vi.fn();

  beforeEach(async () => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);

    const moduleRef = await createProviderWithConfig({
      OPENROUTER_API_KEY: SECRET_KEY,
      OPENROUTER_MODEL: 'nvidia/nemotron-3.5-lightning:free',
    });

    provider = moduleRef.get(OpenRouterLlmProvider);
    Object.assign(provider, { timeoutMs: 40, retryDelayMs: 5 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('envoie une requête compatible OpenAI vers OpenRouter avec température 0.2', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '  Réponse en français.  ' } }],
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    );

    const answer = await provider.generate(MESSAGES);

    expect(answer).toBe('Réponse en français.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(init.headers).toMatchObject({
      Authorization: `Bearer ${SECRET_KEY}`,
    });
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'nvidia/nemotron-3.5-lightning:free',
      messages: MESSAGES,
      temperature: 0.2,
      max_tokens: 1024,
      reasoning: { enabled: false },
    });
  });

  it('convertit une clé invalide (401) en erreur propre sans fuiter la clé ni le prompt', async () => {
    const errorSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { message: `Invalid auth ${SECRET_KEY}` } }),
        { status: 401 },
      ),
    );

    const err = await provider.generate(MESSAGES).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    expect((err as LlmUnavailableError).code).toBe('LLM_UNAVAILABLE');
    expect((err as LlmUnavailableError).message).toBe(
      'Service de génération temporairement indisponible',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const logged = errorSpy.mock.calls.flat().join(' ');
    expect(logged).not.toContain(SECRET_KEY);
    expect(logged).not.toContain(SECRET_PROMPT);
    expect(logged).not.toContain('Invalid auth');
  });

  it('gère un délai dépassé (timeout) avec une erreur propre sans fuiter les données', async () => {
    const errorSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    fetchMock.mockImplementationOnce(
      (_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(
              new DOMException(
                'The operation was aborted due to timeout',
                'TimeoutError',
              ),
            );
          });
        }),
    );

    const err = await provider.generate(MESSAGES).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    expect((err as LlmUnavailableError).code).toBe('LLM_UNAVAILABLE');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const logged = errorSpy.mock.calls.flat().join(' ');
    expect(logged).not.toContain(SECRET_KEY);
    expect(logged).not.toContain(SECRET_PROMPT);
  });

  it('respecte le plafond global de durée sur toute la chaîne principal + secours', async () => {
    const errorSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const moduleRef = await createProviderWithConfig({
      OPENROUTER_API_KEY: SECRET_KEY,
      OPENROUTER_MODEL: 'nvidia/nemotron-3.5-lightning:free',
      OPENROUTER_FALLBACK_MODEL: 'meta/muse-ember-1.1:free',
      OPENROUTER_SECOND_FALLBACK_MODEL:
        'nvidia/nemotron-3-ultra-550b-a55b:free',
    });
    const withCap = moduleRef.get(OpenRouterLlmProvider);
    /* chaque appel pourrait durer 500 ms, mais la chaîne entière est plafonnée à 60 ms */
    Object.assign(withCap, {
      timeoutMs: 500,
      totalTimeoutMs: 60,
      retryDelayMs: 30,
    });

    fetchMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve(
                  new Response(
                    JSON.stringify({ error: { message: 'slow 503' } }),
                    { status: 503 },
                  ),
                ),
              45,
            ),
          ),
      )
      .mockImplementationOnce(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(
                new DOMException(
                  'The operation was aborted due to timeout',
                  'TimeoutError',
                ),
              );
            });
          }),
      );

    const started = Date.now();
    const err = await withCap.generate(MESSAGES).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    expect((err as LlmUnavailableError).code).toBe('LLM_UNAVAILABLE');
    /* le délai global configuré est de 60 ms ; 300 ms laisse une marge de 5×
       pour l'ordonnancement des timers Node en environnement de test/CI */
    expect(Date.now() - started).toBeLessThan(300);
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(2);
    expect(errorSpy.mock.calls.flat().join(' ')).not.toContain(SECRET_KEY);
  });

  it('ne réessaie jamais le même modèle sur 429 sans secours', async () => {
    const errorSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const rateLimitBody = JSON.stringify({
      error: {
        message: 'Provider returned error: rate limited upstream',
        metadata: { provider_name: 'Nvidia', raw_secret_dump: 'ignore-me' },
      },
    });
    fetchMock.mockResolvedValueOnce(
      new Response(rateLimitBody, { status: 429 }),
    );

    const err = await provider.generate(MESSAGES).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmRateLimitedError);
    expect((err as LlmRateLimitedError).code).toBe('LLM_RATE_LIMITED');
    expect((err as LlmRateLimitedError).getStatus()).toBe(
      HttpStatus.TOO_MANY_REQUESTS,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const logged = errorSpy.mock.calls.flat().join(' ');
    expect(logged).toContain('Nvidia');
    expect(logged).toContain('Provider returned error: rate limited upstream');
    expect(logged).not.toContain('raw_secret_dump');
    expect(logged).not.toContain(SECRET_KEY);
    expect(logged).not.toContain(SECRET_PROMPT);
  });

  it('bascule immédiatement sur le secours lors d’un 429 sans pause ni retry sur le principal', async () => {
    const warnSpy = vi
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => {});
    const moduleRef = await createProviderWithConfig({
      OPENROUTER_API_KEY: SECRET_KEY,
      OPENROUTER_MODEL: 'nvidia/nemotron-3.5-lightning:free',
      OPENROUTER_FALLBACK_MODEL: 'meta/muse-ember-1.1:free',
    });
    const withFallback = moduleRef.get(OpenRouterLlmProvider);
    /* pause longue configurée : un 429 ne doit pas l'attendre */
    Object.assign(withFallback, { timeoutMs: 200, retryDelayMs: 500 });

    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              message: 'saturated',
              metadata: { provider_name: 'Nvidia' },
            },
          }),
          {
            status: 429,
          },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Réponse via secours [1]' } }],
          }),
          {
            status: 200,
          },
        ),
      );

    const started = Date.now();
    await expect(withFallback.generate(MESSAGES)).resolves.toBe(
      'Réponse via secours [1]',
    );
    expect(Date.now() - started).toBeLessThan(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(
        (fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string,
      ),
    ).toMatchObject({
      model: 'nvidia/nemotron-3.5-lightning:free',
      reasoning: { enabled: false },
    });
    expect(
      JSON.parse(
        (fetchMock.mock.calls[1] as [string, RequestInit])[1].body as string,
      ),
    ).toMatchObject({
      model: 'meta/muse-ember-1.1:free',
      reasoning: { effort: 'low', exclude: true },
    });
    expect(warnSpy.mock.calls.flat().join(' ')).toContain('Nvidia');
  });

  it('renvoie une erreur propre sans détail fournisseur quand principal et secours échouent', async () => {
    const errorSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    const moduleRef = await createProviderWithConfig({
      OPENROUTER_API_KEY: SECRET_KEY,
      OPENROUTER_MODEL: 'nvidia/nemotron-3.5-lightning:free',
      OPENROUTER_FALLBACK_MODEL: 'meta/muse-ember-1.1:free',
    });
    const withFallback = moduleRef.get(OpenRouterLlmProvider);
    Object.assign(withFallback, { timeoutMs: 40, retryDelayMs: 5 });

    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ error: { message: 'secret upstream 429' } }),
          { status: 429 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              message: 'secret fallback 503',
              metadata: { provider_name: 'Meta' },
            },
          }),
          { status: 503 },
        ),
      );

    const err = await withFallback.generate(MESSAGES).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    expect((err as LlmUnavailableError).code).toBe('LLM_UNAVAILABLE');
    expect((err as LlmUnavailableError).message).toBe(
      'Service de génération temporairement indisponible',
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const logged = errorSpy.mock.calls.flat().join(' ');
    expect(logged).toContain('Meta');
    expect(logged).toContain('secret fallback 503');
    expect(logged).not.toContain(SECRET_KEY);
    expect(logged).not.toContain(SECRET_PROMPT);
  });

  it('compte aussi le secours dans le plafond global MAX_LLM_CALLS_PER_DAY', async () => {
    const moduleRef = await createProviderWithConfig(
      {
        OPENROUTER_API_KEY: SECRET_KEY,
        OPENROUTER_MODEL: 'nvidia/nemotron-3.5-lightning:free',
        OPENROUTER_FALLBACK_MODEL: 'meta/muse-ember-1.1:free',
      },
      3,
    );
    const withFallback = moduleRef.get(OpenRouterLlmProvider);
    const quota = moduleRef.get(LlmQuotaService);
    Object.assign(withFallback, { timeoutMs: 40, retryDelayMs: 5 });

    /* 1re question : principal 429 + secours 200 = 2 appels comptés sur 3 */
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: '429' } }), {
          status: 429,
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ choices: [{ message: { content: 'OK secours' } }] }),
          { status: 200 },
        ),
      );
    await expect(withFallback.generate(MESSAGES)).resolves.toBe('OK secours');
    expect(await quota.getUsedCount()).toBe(2);

    /* 2e question : principal consomme le 3e et dernier appel puis échoue en 429 -> le secours est bloqué par le plafond */
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: '429' } }), {
        status: 429,
      }),
    );
    const err = await withFallback.generate(MESSAGES).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(
      HttpStatus.TOO_MANY_REQUESTS,
    );
    expect((err as HttpException).message).toBe(
      'Limite quotidienne de la démo atteinte',
    );
    expect(await quota.getUsedCount()).toBe(3);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('démarre sans aucune variable Groq quand LLM_PROVIDER=openrouter', async () => {
    expect(() =>
      envSchema.parse({
        DATABASE_URL: 'postgresql://localhost/db',
        RATE_LIMIT_SECRET: 'secret-de-test',
        MAX_QUESTIONS_PER_SESSION: '10',
        LLM_PROVIDER: 'openrouter',
      }),
    ).toThrow();

    const parsed = envSchema.parse({
      DATABASE_URL: 'postgresql://localhost/db',
      RATE_LIMIT_SECRET: 'secret-de-test',
      MAX_QUESTIONS_PER_SESSION: '10',
      EMBEDDINGS_PROVIDER: 'local',
      LLM_PROVIDER: 'openrouter',
      OPENROUTER_API_KEY: SECRET_KEY,
      GROQ_API_KEY: '',
    });
    expect(parsed.LLM_PROVIDER).toBe('openrouter');
    expect(parsed.OPENROUTER_MODEL).toBe('nvidia/nemotron-3.5-lightning:free');
    expect(parsed.GROQ_API_KEY).toBeUndefined();

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          validate: () => parsed,
        }),
        LlmModule,
        FakeDataSourceModule,
      ],
    }).compile();

    const resolved = moduleRef.get<LlmProvider>(LLM_PROVIDER);
    expect(resolved).toBeInstanceOf(OpenRouterLlmProvider);
  });
});
