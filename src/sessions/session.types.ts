/* en-tête envoyé par le frontend à chaque requête */
export const SESSION_HEADER = 'x-session-id';

/* durée de vie d'une session, en syntaxe interval de Postgres */
export const SESSION_TTL_SQL = `interval '24 hours'`;

export interface ActiveSession {
  id: string;
  questionCount: number;
  createdAt: Date;
}

export interface SessionView {
  sessionId: string;
  remainingQuestions: number;
  expiresAt: string;
}
