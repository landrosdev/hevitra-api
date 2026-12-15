import { InternalServerErrorException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { envSchema } from '../config/env.schema.js';
import { CloudflareEmbeddingsProvider } from './cloudflare.provider.js';
import { EmbeddingsModule } from './embeddings.module.js';
import { EmbeddingsService } from './embeddings.service.js';
import { EMBEDDINGS_PROVIDER } from './embeddings.types.js';
import { LocalE5EmbeddingsProvider } from './local-e5.provider.js';

vi.mock('@huggingface/transformers', () => ({ env: {}, pipeline: vi.fn() }));

describe('EmbeddingsService & LocalE5EmbeddingsProvider', () => {
  let local: LocalE5EmbeddingsProvider;
  const extractor = vi.fn();

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      providers: [LocalE5EmbeddingsProvider],
    }).compile();

    local = moduleRef.get(LocalE5EmbeddingsProvider);
    extractor
      .mockReset()
      .mockResolvedValue({ data: Float32Array.of(0.5, -0.25) });
    Object.assign(local, { extractor });
  });

  it.each(['query', 'passage'] as const)(
    'LocalE5 préfixe le texte avec "%s: "',
    async (kind) => {
      const vector = await local.embed('bonjour', kind);

      expect(extractor).toHaveBeenCalledWith(`${kind}: bonjour`, {
        pooling: 'mean',
        normalize: true,
      });
      expect(vector).toEqual([0.5, -0.25]);
    },
  );

  it('échoue avec un message clair si la dimension reçue ne correspond pas à celle de la base', async () => {
    const fakeProvider = {
      embed: vi.fn().mockResolvedValue(Array.from({ length: 384 }, () => 0.1)),
      embedMany: vi
        .fn()
        .mockResolvedValue([Array.from({ length: 384 }, () => 0.1)]),
    };
    const fakeDb = {
      query: vi.fn().mockResolvedValue([{ type: 'vector(1024)' }]),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        EmbeddingsService,
        { provide: EMBEDDINGS_PROVIDER, useValue: fakeProvider },
        { provide: DataSource, useValue: fakeDb },
      ],
    }).compile();

    const service = moduleRef.get(EmbeddingsService);
    await service.onModuleInit();

    await expect(service.embed('test', 'query')).rejects.toThrow(
      new InternalServerErrorException(
        "Dimension d'embedding incompatible : reçu 384, la base attend 1024",
      ),
    );
    await expect(service.embedMany(['test'], 'passage')).rejects.toThrow(
      new InternalServerErrorException(
        "Dimension d'embedding incompatible : reçu 384, la base attend 1024",
      ),
    );
  });

  it('valide les variables Cloudflare uniquement quand EMBEDDINGS_PROVIDER=cloudflare', async () => {
    expect(() =>
      envSchema.parse({
        DATABASE_URL: 'postgresql://localhost/db',
        RATE_LIMIT_SECRET: 'secret-de-test',
        MAX_QUESTIONS_PER_SESSION: '10',
        LLM_PROVIDER: 'openrouter',
        OPENROUTER_API_KEY: 'sk-or-test',
        EMBEDDINGS_PROVIDER: 'cloudflare',
      }),
    ).toThrow();

    const parsedLocal = envSchema.parse({
      DATABASE_URL: 'postgresql://localhost/db',
      RATE_LIMIT_SECRET: 'secret-de-test',
      MAX_QUESTIONS_PER_SESSION: '10',
      LLM_PROVIDER: 'openrouter',
      OPENROUTER_API_KEY: 'sk-or-test',
      EMBEDDINGS_PROVIDER: 'local',
    });
    expect(parsedLocal.EMBEDDINGS_PROVIDER).toBe('local');

    const parsedCf = envSchema.parse({
      DATABASE_URL: 'postgresql://localhost/db',
      RATE_LIMIT_SECRET: 'secret-de-test',
      MAX_QUESTIONS_PER_SESSION: '10',
      LLM_PROVIDER: 'openrouter',
      OPENROUTER_API_KEY: 'sk-or-test',
      EMBEDDINGS_PROVIDER: 'cloudflare',
      CLOUDFLARE_ACCOUNT_ID: 'acc-123',
      CLOUDFLARE_API_TOKEN: 'cf-tok-123',
    });
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
          validate: () => parsedCf,
        }),
        EmbeddingsModule,
      ],
    }).compile();
    expect(moduleRef.get(EMBEDDINGS_PROVIDER)).toBeInstanceOf(
      CloudflareEmbeddingsProvider,
    );
  });
});
