import { createHmac } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { DataSource } from 'typeorm';
import type { Env } from '../config/env.schema.js';
import type { RateLimitPolicy, RateLimitResult } from './rate-limit.types.js';

@Injectable()
export class IpRateLimitService {
  private readonly saltSecret: string;

  constructor(
    private readonly dataSource: DataSource,
    config: ConfigService<Env, true>,
  ) {
    const secret = config.get('RATE_LIMIT_SECRET', { infer: true });
    if (!secret) {
      throw new Error(
        "RATE_LIMIT_SECRET manquant : variable obligatoire (secret du hachage des IP) — génère-le avec : node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"",
      );
    }
    this.saltSecret = secret;
  }

  /* sur Vercel, on fait uniquement confiance à x-vercel-forwarded-for (injecté et protégé par la plateforme) */
  extractClientIp(request: Request): string {
    if (process.env.VERCEL) {
      const vercelHeader = request.header('x-vercel-forwarded-for');
      const first = vercelHeader?.split(',')[0]?.trim();
      return first || request.socket?.remoteAddress || 'unknown';
    }
    return request.ip || request.socket?.remoteAddress || 'unknown';
  }

  /* hachage HMAC avec sel quotidien UTC : aucune IP brute n'est stockée ni reliée d'un jour à l'autre */
  hashIp(ip: string, utcDay: string): string {
    return createHmac('sha256', this.saltSecret)
      .update(`${utcDay}:${ip}`)
      .digest('hex');
  }

  /* fenêtre glissante atomique en base (compatible PgBouncer transaction mode via pg_advisory_xact_lock) */
  async consume(ip: string, policy: RateLimitPolicy): Promise<RateLimitResult> {
    const [{ utc_day: utcDay }] = await this.dataSource.query<
      { utc_day: string }[]
    >(
      `SELECT to_char((now() AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS utc_day`,
    );
    const ipHash = this.hashIp(ip, utcDay);

    return this.dataSource.transaction(async (manager) => {
      await manager.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
        `${policy.action}:${ipHash}`,
      ]);
      await manager.query(
        `DELETE FROM ip_rate_limits WHERE created_at <= now() - interval '1 day'`,
      );

      const rows = await manager.query<{ created_at: Date }[]>(
        `SELECT created_at FROM ip_rate_limits
         WHERE action = $1 AND ip_hash = $2 AND created_at > now() - ($3 || ' milliseconds')::interval
         ORDER BY created_at ASC`,
        [policy.action, ipHash, String(policy.windowMs)],
      );

      if (rows.length >= policy.limit) {
        const oldestMs = new Date(rows[0].created_at).getTime();
        const retryAfterSeconds = Math.max(
          1,
          Math.ceil((oldestMs + policy.windowMs - Date.now()) / 1000),
        );
        return { allowed: false, retryAfterSeconds };
      }

      await manager.query(
        `INSERT INTO ip_rate_limits (action, ip_hash) VALUES ($1, $2)`,
        [policy.action, ipHash],
      );
      return { allowed: true, retryAfterSeconds: 0 };
    });
  }
}
