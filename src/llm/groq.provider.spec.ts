import { Global, Module } from '@nestjs/common';
import { HttpStatus, Logger } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { createFakeQuotaDataSource } from '../../test/helpers/fake-quota-data-source.js';
import { envSchema } from '../config/env.schema.js';
import { GroqLlmProvider } from './groq.provider.js';
import { LlmModule } from './llm.module.js';
import {
  LLM_PROVIDER,
  type LlmMessage,
  type LlmProvider,
} from './llm.types.js';
import { LlmRateLimitedError, LlmUnavailableError } from '../http/errors.js';

const SECRET_KEY = 'gsk_super_secret_test_key_12345';

/* DataSource global factice : dans l'app réelle, TypeOrmModule.forRoot expose le DataSource partout, ce que LlmModule suppose */
@Global()
@Module({
  providers: [{ provide: DataSource, useValue: createFakeQuotaDataSource() }],
  exports: [DataSource],
})
class FakeDataSourceModule {}
const SECRET_PROMPT = 'Contenu confidentiel du document client xyz';
const MESSAGES: LlmMessage[] = [
  { role: 'system', content: 'Consignes strictes' },
  { role: 'user', content: SECRET_PROMPT },
];

describe('GroqLlmProvider', () => {
  let provider: GroqLlmProvider;
  const fetchMock = vi.fn();

  beforeEach(async () => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);

    const moduleRef = await Test.createTestingModule({
      providers: [
        GroqLlmProvider,
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              ({
                GROQ_API_KEY: SECRET_KEY,
                GROQ_MODEL: 'openai/gpt-oss-120b',
              })[key],
          },
        },
      ],
    }).compile();

    provider = moduleRef.get(GroqLlmProvider);
    Object.assign(provider, { timeoutMs: 40, retryDelayMs: 5 });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('envoie une requête compatible OpenAI avec température 0.2 et retourne le texte', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          choices: [
            { message: { content: '  Réponse claire en français.  ' } },
          ],
        }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        },
      ),
    );

    const answer = await provider.generate(MESSAGES);

    expect(answer).toBe('Réponse claire en français.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(init.headers).toMatchObject({
      Authorization: `Bearer ${SECRET_KEY}`,
    });
    expect(JSON.parse(init.body as string)).toEqual({
      model: 'openai/gpt-oss-120b',
      messages: MESSAGES,
      temperature: 0.2,
      max_completion_tokens: 1024,
      reasoning_effort: 'low',
    });
  });

  it('convertit une clé invalide (401) en erreur propre sans réessayer ni fuiter la clé', async () => {
    const errorSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { message: `Invalid API Key ${SECRET_KEY}` } }),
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
    expect(logged).not.toContain('Invalid API Key');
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
    expect((err as LlmUnavailableError).message).toBe(
      'Service de génération temporairement indisponible',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const logged = errorSpy.mock.calls.flat().join(' ');
    expect(logged).not.toContain(SECRET_KEY);
    expect(logged).not.toContain(SECRET_PROMPT);
  });

  it('ne réessaie pas sur 429 sans modèle de secours et convertit en 429 propre', async () => {
    const errorSpy = vi
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { message: 'raw groq rate limit msg' } }),
        { status: 429 },
      ),
    );

    const err = await provider.generate(MESSAGES).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmRateLimitedError);
    expect((err as LlmRateLimitedError).code).toBe('LLM_RATE_LIMITED');
    expect((err as LlmRateLimitedError).getStatus()).toBe(
      HttpStatus.TOO_MANY_REQUESTS,
    );
    expect((err as LlmRateLimitedError).message).toBe(
      'Service de réponse temporairement saturé, réessaie dans un instant',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const logged = errorSpy.mock.calls.flat().join(' ');
    expect(logged).toContain('raw groq rate limit msg');
    expect(logged).not.toContain(SECRET_KEY);
    expect(logged).not.toContain(SECRET_PROMPT);
  });

  it('réessaie une fois sur erreur serveur 5xx puis renvoie 503 propre', async () => {
    fetchMock.mockResolvedValue(
      new Response('upstream crash', { status: 502 }),
    );

    const err = await provider.generate(MESSAGES).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LlmUnavailableError);
    expect((err as LlmUnavailableError).code).toBe('LLM_UNAVAILABLE');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('valide la configuration LLM au démarrage et injecte le fournisseur via LlmModule', async () => {
    expect(() =>
      envSchema.parse({
        DATABASE_URL: 'postgresql://localhost/db',
        RATE_LIMIT_SECRET: 'secret-de-test',
        MAX_QUESTIONS_PER_SESSION: '10',
        LLM_PROVIDER: 'groq',
      }),
    ).toThrow();

    const parsed = envSchema.parse({
      DATABASE_URL: 'postgresql://localhost/db',
      RATE_LIMIT_SECRET: 'secret-de-test',
      MAX_QUESTIONS_PER_SESSION: '10',
      EMBEDDINGS_PROVIDER: 'local',
      LLM_PROVIDER: 'groq',
      GROQ_API_KEY: SECRET_KEY,
    });
    expect(parsed.LLM_PROVIDER).toBe('groq');
    expect(parsed.GROQ_MODEL).toBe('openai/gpt-oss-120b');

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
    expect(resolved).toBeInstanceOf(GroqLlmProvider);
  });
});
