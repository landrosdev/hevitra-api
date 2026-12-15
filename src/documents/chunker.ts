/* 250 mots FR ≈ 410 tokens : sous la limite de 512 tokens du modèle (au-delà, la fin est ignorée) */
export const CHUNK_WORDS = 250;
/* 35 mots ≈ 14 % de chevauchement : une idée coupée entre deux morceaux reste entière dans l'un d'eux */
export const CHUNK_OVERLAP_WORDS = 35;

export interface Chunk {
  page: number;
  position: number;
  content: string;
}

/* découpe à l'intérieur de chaque page, jamais à travers : le numéro de page reste exact pour les citations */
export function chunkPages(pages: { page: number; text: string }[]): Chunk[] {
  const chunks: Chunk[] = [];
  const step = CHUNK_WORDS - CHUNK_OVERLAP_WORDS;

  for (const { page, text } of pages) {
    const words = text.split(' ').filter(Boolean);
    for (let start = 0; start < words.length; start += step) {
      /* dernier morceau aligné sur la fin de la page : pas de petit reste isolé */
      const end = Math.min(start + CHUNK_WORDS, words.length);
      const from = end === words.length ? Math.max(0, end - CHUNK_WORDS) : start;
      chunks.push({ page, position: chunks.length, content: words.slice(from, end).join(' ') });
      if (end === words.length) break;
    }
  }
  return chunks;
}
