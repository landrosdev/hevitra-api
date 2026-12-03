import { Module } from '@nestjs/common';
import { ThrottlerModule } from '@nestjs/throttler';
import { SessionGuard } from './session.guard.js';
import { SESSION_CREATE_LIMIT, SESSION_CREATE_WINDOW_MS } from './session.types.js';
import { SessionsController } from './sessions.controller.js';
import { SessionsService } from './sessions.service.js';

@Module({
  imports: [
    /* compteur en mémoire : suffit pour une seule instance (Space) */
    ThrottlerModule.forRoot({
      throttlers: [{ ttl: SESSION_CREATE_WINDOW_MS, limit: SESSION_CREATE_LIMIT }],
    }),
  ],
  controllers: [SessionsController],
  providers: [SessionsService, SessionGuard],
  exports: [SessionsService, SessionGuard],
})
export class SessionsModule {}
