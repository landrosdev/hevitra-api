/* nombre de morceaux renvoyés par défaut (4 à 5 pour le prompt) */
export const DEFAULT_RETRIEVAL_LIMIT = 5;

export interface RetrieveChunksParams {
  documentId: string;
  sessionId: string;
  question: string;
  limit?: number;
}

export interface RetrievedChunk {
  id: string;
  content: string;
  page: number | null;
  position: number;
  score: number;
}
