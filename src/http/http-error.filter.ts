import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { HevitraError } from './errors.js';
import { validationErrorFromIssues } from './validation-errors.js';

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
        const error = validationErrorFromIssues(body);
        response.status(error.getStatus()).json({
          statusCode: error.getStatus(),
          message: error.message,
          code: error.code,
        });
        return;
      }
      /* ValidationPipe class-validator (ou pipe par défaut) : { message: string[], error, statusCode } */
      if (
        body &&
        typeof body === 'object' &&
        'message' in body &&
        Array.isArray((body as { message?: unknown }).message)
      ) {
        const messages = (body as { message: unknown[] }).message;
        const first = messages.find((item) => typeof item === 'string');
        const status = exception.getStatus();
        response.status(status).json({
          statusCode: status,
          message: typeof first === 'string' ? first : 'Requête invalide',
          code: 'BAD_REQUEST',
        });
        return;
      }
      /* autre erreur Nest objet sans code : on garde status et message, on ajoute le format uniforme */
      if (body && typeof body === 'object') {
        const status = exception.getStatus();
        const rawMessage =
          'message' in body
            ? (body as { message?: unknown }).message
            : undefined;
        const rawCode =
          'code' in body ? (body as { code?: unknown }).code : undefined;
        response.status(status).json({
          statusCode: status,
          message:
            typeof rawMessage === 'string'
              ? rawMessage
              : 'Requête invalide',
          code: typeof rawCode === 'string' ? rawCode : 'BAD_REQUEST',
        });
        return;
      }
      response.status(exception.getStatus()).json(body);
      return;
    }

    /* corps JSON illisible (ex. parse Express) : erreur client propre, pas un 500 */
    if ((exception as { status?: unknown })?.status === 400) {
      response.status(400).json({
        statusCode: 400,
        message: 'Corps de la requête invalide',
        code: 'BAD_REQUEST',
      });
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
