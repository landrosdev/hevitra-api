export type EmbeddingKind = 'query' | 'passage';

/* dimension par défaut attendue en base pour @cf/baai/bge-m3 */
export const DEFAULT_EMBEDDING_DIMS = 1024;

export const EMBEDDINGS_PROVIDER = Symbol('EMBEDDINGS_PROVIDER');

export interface EmbeddingsProvider {
  embed(text: string, kind: EmbeddingKind): Promise<number[]>;
  embedMany(texts: string[], kind: EmbeddingKind): Promise<number[][]>;
}
