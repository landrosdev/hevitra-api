import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  createParamDecorator,
} from '@nestjs/common';
import type { Request } from 'express';
import { SessionsService } from './sessions.service.js';
import {
  type ActiveSession,
  SESSION_HEADER,
  SESSION_TTL_MS,
} from './session.types.js';
import {
  SessionExpiredError,
  SessionMissingError,
  SessionNotFoundError,
  SessionInvalidError,
} from '../http/errors.js';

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
      throw new SessionMissingError();
    }
    /* un id mal formé ne va pas jusqu'à Postgres (qui renverrait une erreur de type uuid) */
    if (!UUID_RE.test(id)) {
      throw new SessionInvalidError();
    }
    const row = await this.sessions.findById(id);
    if (!row) {
      throw new SessionNotFoundError();
    }
    if (new Date(row.created_at).getTime() <= Date.now() - SESSION_TTL_MS) {
      throw new SessionExpiredError();
    }

    request.hevitraSession = { id: row.id, questionCount: row.question_count, createdAt: new Date(row.created_at) };
    return true;
  }
}

/* session validée par SessionGuard */
export const CurrentSession = createParamDecorator(
  (_data: unknown, context: ExecutionContext): ActiveSession =>
    context.switchToHttp().getRequest<RequestWithSession>().hevitraSession!,
);
