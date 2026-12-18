import { HttpStatus } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import { createFakeQuotaDataSource } from '../../test/helpers/fake-quota-data-source.js';
import type { Env } from '../config/env.schema.js';
import { LlmQuotaService } from './llm-quota.service.js';
import { DailyLlmLimitError } from '../http/errors.js';

function makeQuota(maxCallsPerDay: number) {
  const fake = createFakeQuotaDataSource();
  const config = { get: () => maxCallsPerDay } as unknown as ConfigService<
    Env,
    true
  >;
  const quota = new LlmQuotaService(fake as unknown as DataSource, config);
  return { quota, fake };
}

describe('LlmQuotaService (compteur en base)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('compte en base et refuse au-delà du plafond quotidien', async () => {
    const { quota } = makeQuota(2);

    expect(await quota.hasRemaining()).toBe(true);
    expect(await quota.getUsedCount()).toBe(0);

    await quota.consumeOrThrow();
    await quota.consumeOrThrow();

    expect(await quota.getUsedCount()).toBe(2);
    expect(await quota.hasRemaining()).toBe(false);
    const error = await quota.consumeOrThrow().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DailyLlmLimitError);
    expect((error as DailyLlmLimitError).code).toBe('DAILY_LLM_LIMIT');
    expect((error as DailyLlmLimitError).getStatus()).toBe(
      HttpStatus.TOO_MANY_REQUESTS,
    );
    expect((error as DailyLlmLimitError).message).toBe(
      'Limite quotidienne de la démo atteinte',
    );
  });

  it('deux appels simultanés pour le dernier appel restant : un seul passe', async () => {
    const { quota } = makeQuota(1);

    const results = await Promise.allSettled([
      quota.consumeOrThrow(),
      quota.consumeOrThrow(),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(await quota.getUsedCount()).toBe(1);
  });

  it('remet le compteur à zéro à minuit UTC et non à minuit heure locale', async () => {
    vi.useFakeTimers();
    /* 2026-12-12 20:55 UTC = 23:55 UTC+3 */
    vi.setSystemTime(new Date('2026-12-12T20:55:00.000Z'));

    const { quota } = makeQuota(2);
    await quota.consumeOrThrow();
    await quota.consumeOrThrow();
    expect(await quota.hasRemaining()).toBe(false);

    /* 2026-12-12 21:30 UTC = 2026-12-13 00:30 UTC+3 (minuit local passé, mais toujours le 12 en UTC) */
    vi.setSystemTime(new Date('2026-12-12T21:30:00.000Z'));
    expect(await quota.hasRemaining()).toBe(false);
    expect(await quota.getUsedCount()).toBe(2);

    /* 2026-12-13 00:00:05 UTC : nouveau jour UTC -> nouvelle ligne à zéro */
    vi.setSystemTime(new Date('2026-12-13T00:00:05.000Z'));
    expect(await quota.hasRemaining()).toBe(true);
    expect(await quota.getUsedCount()).toBe(0);

    await quota.consumeOrThrow();
    expect(await quota.getUsedCount()).toBe(1);
  });
});
