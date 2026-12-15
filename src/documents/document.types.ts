/* plafond de documents envoyés par session (les exemples ne comptent pas) */
export const MAX_DOCUMENTS_PER_SESSION = 3;

/* plafond d'envois de PDF par IP : 5 toutes les 15 minutes (fenêtre glissante en base) */
export const DOCUMENT_UPLOAD_LIMIT = 5;
export const DOCUMENT_UPLOAD_WINDOW_MS = 15 * 60_000;

/* en dessous de ce total de caractères, le PDF est considéré sans texte (scanné) */
export const MIN_DOCUMENT_CHARS = 100;

export interface DocumentView {
  id: string;
  title: string;
  isExample: boolean;
  pageCount: number | null;
  createdAt: string;
}

export interface UploadedDocumentView extends DocumentView {
  chunkCount: number;
}
