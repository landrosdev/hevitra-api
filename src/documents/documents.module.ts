import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MulterModule } from '@nestjs/platform-express';
import type { Env } from '../config/env.schema.js';
import { EmbeddingsModule } from '../embeddings/embeddings.module.js';
import { RateLimitModule } from '../rate-limit/rate-limit.module.js';
import { SessionsModule } from '../sessions/sessions.module.js';
import { DocumentsController } from './documents.controller.js';
import { DocumentsService } from './documents.service.js';
import { PdfExtractor } from './pdf/pdf-extractor.js';

@Module({
  imports: [
    SessionsModule,
    EmbeddingsModule,
    RateLimitModule,
    /* sans dossier de destination, multer garde le fichier en mémoire ; envoi coupé au-delà de MAX_PDF_MB */
    MulterModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        limits: {
          fileSize: Math.floor(
            config.get('MAX_PDF_MB', { infer: true }) * 1024 * 1024,
          ),
          files: 1,
        },
      }),
    }),
  ],
  controllers: [DocumentsController],
  providers: [DocumentsService, PdfExtractor],
  exports: [DocumentsService],
})
export class DocumentsModule {}
