import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { HevitraError } from './errors.js';

/* format d'erreur uniforme : { statusCode, message, code } comme les exceptions Nest,
   jamais de détail interne renvoyé ; le code est stable (MAJUSCULES, anglais) et ne change
   pas quand le message évolue, pour que les clients puissent s'y fier */
@Catch()
export class UniformHttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(UniformHttpErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (response.headersSent) return;

    /* erreur typée Hevitra : code stable, statusCode et message inchangés */
    if (exception instanceof HevitraError) {
      response.status(exception.getStatus()).json({
        statusCode: exception.getStatus(),
        message: exception.message,
        code: exception.code,
      });
      return;
    }

    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      if (typeof body === 'string') {
        response
          .status(exception.getStatus())
          .json({ statusCode: exception.getStatus(), message: body });
        return;
      }
      /* StandardSchemaValidationPipe (Zod) : le corps est le tableau d'issues de validation */
      if (Array.isArray(body)) {
        const issue = body[0] ?? {};
        response.status(400).json({
          statusCode: 400,
          message:
            typeof issue.message === 'string' ? issue.message : 'Requête invalide',
          code: validationIssueCode(issue),
        });
        return;
      }
      response.status(exception.getStatus()).json(body);
      return;
    }

    /* corps JSON illisible (ex. parse Express) : erreur client propre, pas un 500 */
    if ((exception as { status?: unknown })?.status === 400) {
      response
        .status(400)
        .json({ statusCode: 400, message: 'Corps de la requête invalide' });
      return;
    }

    /* jamais le message de l'exception (peut contenir des données) : seulement son type */
    this.logger.error(
      `Erreur non gérée (${exception instanceof Error ? exception.name : 'inconnue'})`,
    );
    response
      .status(500)
      .json({ statusCode: 500, message: 'Erreur interne du serveur', code: 'INTERNAL_ERROR' });
  }
}

/* déduit un code stable à partir de la structure de l'issue Zod (jamais de son message) */
function validationIssueCode(issue: unknown): string {
  const path =
    issue && typeof issue === 'object' && 'path' in issue && Array.isArray(issue.path)
      ? issue.path.join('.')
      : '';
  if (path.startsWith('question')) {
    if ((issue as { code?: unknown }).code === 'too_small') return 'QUESTION_EMPTY';
    if ((issue as { code?: unknown }).code === 'too_big') return 'QUESTION_TOO_LONG';
    return 'QUESTION_INVALID';
  }
  if (path.startsWith('documentId')) return 'DOCUMENT_INVALID';
  return 'BAD_REQUEST';
}
