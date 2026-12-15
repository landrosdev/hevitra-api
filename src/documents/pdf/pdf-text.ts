/* un vrai PDF commence par la signature %PDF- (on lit le contenu, pas l'extension ni le type annoncé) */
export function isPdf(buffer: Buffer): boolean {
  return buffer.subarray(0, 5).toString('latin1') === '%PDF-';
}

/* espaces, sauts de ligne parasites et mots coupés en fin de ligne */
export function cleanPageText(raw: string): string {
  return raw
    .replace(/(\p{L})-\s*\n\s*(\p{L})/gu, '$1$2')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F­]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/* une page avec moins de caractères que ça est considérée vide (numéro de page seul, image...) */
export const MIN_PAGE_CHARS = 20;

/* nom de fichier -> titre sûr : sans chemin, extension, caractères de contrôle ni balises, 120 caractères max */
export function sanitizeTitle(originalName: string | undefined): string {
  /* multer décode le nom en latin1 : on le relit en UTF-8 pour garder les accents */
  const utf8 = Buffer.from(originalName ?? '', 'latin1').toString('utf8');
  const title = utf8
    .split(/[\\/]/)
    .pop()!
    .replace(/\.pdf$/i, '')
    .replace(/[\u0000-\u001F\u007F<>"`]/g, '')
    .replace(/[_\s]+/g, ' ')
    .trim()
    .slice(0, 120)
    .trim();
  return title || 'Document sans titre';
}
