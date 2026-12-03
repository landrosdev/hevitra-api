import { Test, TestingModule } from '@nestjs/testing';
import { EmbeddingsService } from './embeddings.service.js';

describe('EmbeddingsService', () => {
  let service: EmbeddingsService;
  const extractor = vi.fn();

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [EmbeddingsService],
    }).compile();

    service = module.get(EmbeddingsService);
    /* faux modèle : onModuleInit n'est pas appelé, on injecte l'extracteur à la main */
    extractor.mockReset().mockResolvedValue({ data: Float32Array.of(0.5, -0.25) });
    Object.assign(service, { extractor });
  });

  it.each(['query', 'passage'] as const)('préfixe le texte avec "%s: "', async (kind) => {
    const vector = await service.embed('bonjour', kind);

    expect(extractor).toHaveBeenCalledWith(`${kind}: bonjour`, {
      pooling: 'mean',
      normalize: true,
    });
    expect(vector).toEqual([0.5, -0.25]);
  });
});
