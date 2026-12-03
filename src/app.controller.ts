import { Controller, Get, Query } from '@nestjs/common';
import { AppService } from './app.service.js';
import { EmbeddingsService } from './embeddings/embeddings.service.js';

@Controller()
export class AppController {
  constructor(
    private readonly appService: AppService,
    private readonly embeddings: EmbeddingsService,
  ) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  /* TEMPORAIRE : route de test des embeddings, à supprimer après vérification */
  @Get('embed-test')
  async embedTest(@Query('q') q = 'bonjour') {
    const v = await this.embeddings.embed(q, 'query');
    return { dimensions: v.length, extrait: v.slice(0, 3) };
  }
}
