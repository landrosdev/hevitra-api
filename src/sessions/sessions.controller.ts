import { Controller, Get, Post, UseGuards } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { CurrentSession, SessionGuard } from './session.guard.js';
import type { ActiveSession, SessionView } from './session.types.js';
import { SessionsService } from './sessions.service.js';

@Controller('sessions')
export class SessionsController {
  constructor(private readonly sessions: SessionsService) {}

  /* plafond de créations par IP : sans comptes, c'est ce qui protège la limite de questions */
  @Post()
  @UseGuards(ThrottlerGuard)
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
