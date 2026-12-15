import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ServerlessQuotaAndRateLimits1797200000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    /* compteur global quotidien d'appels LLM partagé entre toutes les instances serverless */
    await queryRunner.query(`
      CREATE TABLE daily_llm_usage (
        utc_day date PRIMARY KEY,
        call_count int NOT NULL DEFAULT 0
      );
    `);

    /* limitation de débit par hachage d'IP (sel quotidien, jamais d'IP brute) sur fenêtre glissante */
    await queryRunner.query(`
      CREATE TABLE ip_rate_limits (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        action text NOT NULL,
        ip_hash text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX ip_rate_limits_lookup_idx ON ip_rate_limits (action, ip_hash, created_at);
      CREATE INDEX ip_rate_limits_created_at_idx ON ip_rate_limits (created_at);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS ip_rate_limits;
      DROP TABLE IF EXISTS daily_llm_usage;
    `);
  }
}
