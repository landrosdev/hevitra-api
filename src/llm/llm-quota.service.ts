import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { Env } from '../config/env.schema.js';

/* compteur global quotidien d'appels LLM en base (partagé entre instances serverless, remise à zéro à 00:00 UTC) */
@Injectable()
export class LlmQuotaService {
  private readonly maxCallsPerDay: number;

  constructor(
    private readonly dataSource: DataSource,
    config: ConfigService<Env, true>,
  ) {
    this.maxCallsPerDay = config.get('MAX_LLM_CALLS_PER_DAY', { infer: true });
  }

  async hasRemaining(): Promise<boolean> {
    const used = await this.getUsedCount();
    return used < this.maxCallsPerDay;
  }

  /* incrément atomique : deux instances ou requêtes simultanées ne peuvent jamais dépasser MAX_LLM_CALLS_PER_DAY */
  async consumeOrThrow(): Promise<void> {
    const [row] = await this.dataSource.query<{ call_count: number }[]>(
      `INSERT INTO daily_llm_usage (utc_day, call_count)
       VALUES ((now() AT TIME ZONE 'UTC')::date, 1)
       ON CONFLICT (utc_day) DO UPDATE
         SET call_count = daily_llm_usage.call_count + 1
         WHERE daily_llm_usage.call_count < $1
       RETURNING call_count`,
      [this.maxCallsPerDay],
    );
    if (!row) {
      throw new HttpException('Limite quotidienne de la démo atteinte', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  async getUsedCount(): Promise<number> {
    const [row] = await this.dataSource.query<{ call_count: number }[]>(
      `SELECT call_count FROM daily_llm_usage WHERE utc_day = (now() AT TIME ZONE 'UTC')::date`,
    );
    return row?.call_count ?? 0;
  }
}
