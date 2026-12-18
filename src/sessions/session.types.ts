/* en-tête envoyé par le frontend à chaque requête */
export const SESSION_HEADER = 'x-session-id';

/* durée de vie d'une session, en syntaxe interval de Postgres */
export const SESSION_TTL_SQL = `interval '24 hours'`;
/* durée de vie d'une session, en millisecondes (24 h) */
export const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/* plafond de créations de sessions par IP : 5 toutes les 15 minutes */
export const SESSION_CREATE_LIMIT = 5;
export const SESSION_CREATE_WINDOW_MS = 15 * 60_000;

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
