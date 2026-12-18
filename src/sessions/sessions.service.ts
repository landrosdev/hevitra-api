import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { Env } from '../config/env.schema.js';
import {
  type ActiveSession,
  type SessionView,
  SESSION_TTL_MS,
  SESSION_TTL_SQL,
} from './session.types.js';
import { SessionQuestionLimitError } from '../http/errors.js';

interface SessionRow {
  id: string;
  question_count: number;
  created_at: Date;
}

@Injectable()
export class SessionsService {
  private readonly maxQuestions: number;

  constructor(
    private readonly dataSource: DataSource,
    config: ConfigService<Env, true>,
  ) {
    this.maxQuestions = config.get('MAX_QUESTIONS_PER_SESSION', { infer: true });
  }

  /* nettoie les sessions expirées à chaque création (fiable même si le Space s'endort), la cascade fait le reste */
  async create(): Promise<SessionView> {
    await this.dataSource.query(`DELETE FROM sessions WHERE created_at <= now() - ${SESSION_TTL_SQL}`);
    const [row] = await this.dataSource.query<SessionRow[]>(
      `INSERT INTO sessions DEFAULT VALUES RETURNING id, question_count, created_at`,
    );
    return this.toView(this.toSession(row));
  }

  /* null si la session n'existe pas ou a plus de 24 h */
  async findActive(id: string): Promise<ActiveSession | null> {
    const [row] = await this.dataSource.query<SessionRow[]>(
      `SELECT id, question_count, created_at FROM sessions
       WHERE id = $1 AND created_at > now() - ${SESSION_TTL_SQL}`,
      [id],
    );
    return row ? this.toSession(row) : null;
  }

  /* vérification et incrément en une seule instruction : deux requêtes simultanées ne peuvent pas dépasser la limite */
  async consumeQuestion(id: string): Promise<number> {
    const [row] = await this.dataSource.query<SessionRow[]>(
      `WITH updated AS (
         UPDATE sessions SET question_count = question_count + 1
         WHERE id = $1 AND question_count < $2 AND created_at > now() - ${SESSION_TTL_SQL}
         RETURNING id, question_count, created_at
       ) SELECT * FROM updated`,
      [id, this.maxQuestions],
    );
    if (!row) {
      throw new SessionQuestionLimitError(
        `Limite de ${this.maxQuestions} questions atteinte pour cette session`,
      );
    }
    return this.maxQuestions - row.question_count;
  }

  /* la session avec cet id, quel que soit son âge (null si elle n'existe pas) */
  async findById(id: string): Promise<SessionRow | null> {
    const [row] = await this.dataSource.query<SessionRow[]>(
      `SELECT id, question_count, created_at FROM sessions WHERE id = $1`,
      [id],
    );
    return row ?? null;
  }

  /* rend la question à la session si l'appel au LLM échoue */
  async refundQuestion(id: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE sessions SET question_count = question_count - 1 WHERE id = $1 AND question_count > 0`,
      [id],
    );
  }

  toView(session: ActiveSession): SessionView {
    return {
      sessionId: session.id,
      remainingQuestions: Math.max(0, this.maxQuestions - session.questionCount),
      expiresAt: new Date(session.createdAt.getTime() + SESSION_TTL_MS).toISOString(),
    };
  }

  private toSession(row: SessionRow): ActiveSession {
    return { id: row.id, questionCount: row.question_count, createdAt: new Date(row.created_at) };
  }
}
