import { Controller, Get, Post, UseGuards } from '@nestjs/common';
import {
  RateLimit,
  IpRateLimitGuard,
} from '../rate-limit/ip-rate-limit.guard.js';
import { CurrentSession, SessionGuard } from './session.guard.js';
import {
  SESSION_CREATE_LIMIT,
  SESSION_CREATE_WINDOW_MS,
  type ActiveSession,
  type SessionView,
} from './session.types.js';
import { SessionsService } from './sessions.service.js';

@Controller('sessions')
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  /* plafond de créations par IP : sans comptes, c'est ce qui protège la limite de questions */
  @Post()
  @UseGuards(IpRateLimitGuard)
  @RateLimit({
    action: 'session-create',
    limit: SESSION_CREATE_LIMIT,
    windowMs: SESSION_CREATE_WINDOW_MS,
    message:
      'Trop de créations de sessions depuis cette IP, réessaie dans un instant',
  })
  create(): Promise<SessionView> {
    return this.sessions.create();
  }

  /* état de la session courante (questions restantes, expiration) */
  @Get('current')
  @UseGuards(SessionGuard)
  current(@CurrentSession() session: ActiveSession): SessionView {
    return this.sessions.toView(session);
  }
}
