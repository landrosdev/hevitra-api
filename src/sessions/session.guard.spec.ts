import { ExecutionContext } from '@nestjs/common';
import { SessionsService } from './sessions.service.js';
import { SessionGuard } from './session.guard.js';
import {
  SessionExpiredError,
  SessionMissingError,
  SessionNotFoundError,
  SessionInvalidError,
} from '../http/errors.js';

const FRESH = new Date().toISOString();
const EXPIRED = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();

function makeContext(header: string | undefined): ExecutionContext {
  return {
    switchToHttp: () => ({
      getRequest: () => ({
        header: (name: string) => (name === 'x-session-id' ? header : undefined),
      }),
      getResponse: () => ({ headersSent: false }),
    }),
  } as unknown as ExecutionContext;
}

function makeSessions(findById: ReturnType<typeof vi.fn>) {
  return { findById } as unknown as SessionsService;
}

describe('SessionGuard (en-tête X-Session-Id)', () => {
  it('header manquant : SESSION_MISSING (401)', async () => {
    const findById = vi.fn();
    const guard = new SessionGuard(makeSessions(findById));

    const err = await guard.canActivate(makeContext(undefined)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionMissingError);
    expect((err as SessionMissingError).code).toBe('SESSION_MISSING');
    expect((err as SessionMissingError).getStatus()).toBe(401);
    expect(findById).not.toHaveBeenCalled();
  });

  it('identifiant mal formé : SESSION_INVALID (401), sans aller en base', async () => {
    const findById = vi.fn();
    const guard = new SessionGuard(makeSessions(findById));

    const err = await guard.canActivate(makeContext('pas-un-uuid')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionInvalidError);
    expect((err as SessionInvalidError).code).toBe('SESSION_INVALID');
    expect((err as SessionInvalidError).getStatus()).toBe(401);
    expect(findById).not.toHaveBeenCalled();
  });

  it('uuid valide mais session inconnue : SESSION_NOT_FOUND (401)', async () => {
    const findById = vi.fn().mockResolvedValue(null);
    const guard = new SessionGuard(makeSessions(findById));

    const err = await guard.canActivate(
      makeContext('22222222-2222-4222-8222-222222222222'),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionNotFoundError);
    expect((err as SessionNotFoundError).code).toBe('SESSION_NOT_FOUND');
    expect((err as SessionNotFoundError).getStatus()).toBe(401);
  });

  it('session de plus de 24 h : SESSION_EXPIRED (401)', async () => {
    const findById = vi.fn().mockResolvedValue({
      id: '22222222-2222-4222-8222-222222222222',
      question_count: 0,
      created_at: EXPIRED,
    });
    const guard = new SessionGuard(makeSessions(findById));

    const err = await guard.canActivate(
      makeContext('22222222-2222-4222-8222-222222222222'),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SessionExpiredError);
    expect((err as SessionExpiredError).code).toBe('SESSION_EXPIRED');
    expect((err as SessionExpiredError).getStatus()).toBe(401);
  });

  it('session valide : laisse passer et attache la session à la requête', async () => {
    const findById = vi.fn().mockResolvedValue({
      id: '22222222-2222-4222-8222-222222222222',
      question_count: 1,
      created_at: FRESH,
    });
    const guard = new SessionGuard(makeSessions(findById));

    await expect(
      guard.canActivate(makeContext('22222222-2222-4222-8222-222222222222')),
    ).resolves.toBe(true);
  });
});
