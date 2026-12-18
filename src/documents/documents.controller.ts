import {
  type ArgumentsHost,
  Catch,
  Controller,
  type ExceptionFilter,
  Get,
  PayloadTooLargeException,
  Post,
  UploadedFile,
  UseFilters,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { CurrentSession, SessionGuard } from '../sessions/session.guard.js';
import type { ActiveSession } from '../sessions/session.types.js';
import {
  RateLimit,
  IpRateLimitGuard,
} from '../rate-limit/ip-rate-limit.guard.js';
import {
  DOCUMENT_UPLOAD_LIMIT,
  DOCUMENT_UPLOAD_WINDOW_MS,
} from './document.types.js';
import type { DocumentView, UploadedDocumentView } from './document.types.js';
import { DocumentsService } from './documents.service.js';
import { sanitizeTitle } from './pdf/pdf-text.js';

/* multer coupe l'envoi dès que la taille max est dépassée : on remplace son message anglais par un message clair */
@Catch(PayloadTooLargeException)
class TooLargeFilter implements ExceptionFilter {
  constructor(private readonly documents: DocumentsService) {}

  catch(_exception: PayloadTooLargeException, host: ArgumentsHost) {
    const error = this.documents.tooLarge();
    host
      .switchToHttp()
      .getResponse<Response>()
      .status(413)
      .json({ statusCode: 413, message: error.message, code: error.code });
  }
}

@Controller('documents')
@UseGuards(SessionGuard)
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get()
  list(@CurrentSession() session: ActiveSession): Promise<DocumentView[]> {
    return this.documents.list(session.id);
  }

  /* le fichier reste en mémoire (pas de disque) et est jeté après traitement */
  @Post()
  @UseGuards(IpRateLimitGuard)
  @RateLimit({
    action: 'document-upload',
    limit: DOCUMENT_UPLOAD_LIMIT,
    windowMs: DOCUMENT_UPLOAD_WINDOW_MS,
    message: 'Trop d’envois de PDF depuis cette IP, réessaie dans un instant',
  })
  @UseFilters(TooLargeFilter)
  @UseInterceptors(FileInterceptor('file'))
  upload(
    @CurrentSession() session: ActiveSession,
    @UploadedFile() file: { buffer: Buffer; originalname: string } | undefined,
  ): Promise<UploadedDocumentView> {
    return this.documents.upload(
      file?.buffer,
      sanitizeTitle(file?.originalname),
      { sessionId: session.id },
    );
  }
}
