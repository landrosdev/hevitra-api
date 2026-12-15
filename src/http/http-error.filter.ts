import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';

/* format d'erreur uniforme : { statusCode, message } comme les exceptions Nest, jamais de détail interne renvoyé */
@Catch()
export class UniformHttpErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(UniformHttpErrorFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    if (response.headersSent) return;

    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      if (typeof body === 'string') {
        response
          .status(exception.getStatus())
          .json({ statusCode: exception.getStatus(), message: body });
      } else {
        response.status(exception.getStatus()).json(body);
      }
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
      .json({ statusCode: 500, message: 'Erreur interne du serveur' });
  }
}
