import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  UnauthorizedException,
  createParamDecorator,
} from '@nestjs/common';
import type { Request } from 'express';
import { SessionsService } from './sessions.service.js';
import { type ActiveSession, SESSION_HEADER } from './session.types.js';

type RequestWithSession = Request & { hevitraSession?: ActiveSession };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* vérifie l'en-tête X-Session-Id : la session doit exister et avoir moins de 24 h */
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly sessions: SessionsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithSession>();
    const id = request.header(SESSION_HEADER);

    if (!id) {
      throw new UnauthorizedException(`En-tête X-Session-Id manquant : crée une session avec POST /sessions`);
    }
    /* un id mal formé ne va pas jusqu'à Postgres (qui renverrait une erreur de type uuid) */
    const session = UUID_RE.test(id) ? await this.sessions.findActive(id) : null;
    if (!session) {
      throw new UnauthorizedException('Session inconnue ou expirée (plus de 24 h) : crée une nouvelle session');
    }

    request.hevitraSession = session;
    return true;
  }
}

/* session validée par SessionGuard */
export const CurrentSession = createParamDecorator(
  (_data: unknown, context: ExecutionContext): ActiveSession =>
    context.switchToHttp().getRequest<RequestWithSession>().hevitraSession!,
);
