import { HttpException, HttpStatus } from '@nestjs/common';

/* erreur Hevitra avec un code stable (MAJUSCULES, anglais) que le client peut distinguer sans comparer les messages ;
   le statusCode et le message ne changent pas, seul le champ `code` s'ajoute à la réponse */
export class HevitraError extends HttpException {
  readonly code: string;

  constructor(code: string, statusCode: number, message: string) {
    super(message, statusCode);
    this.code = code;
  }
}

/* ---------- Sessions ---------- */

export class SessionMissingError extends HevitraError {
  constructor(
    message = 'En-tête X-Session-Id manquant : crée une session avec POST /sessions',
  ) {
    super('SESSION_MISSING', HttpStatus.UNAUTHORIZED, message);
  }
}

export class SessionInvalidError extends HevitraError {
  constructor(
    message = 'Session inconnue ou expirée (plus de 24 h) : crée une nouvelle session',
  ) {
    super('SESSION_INVALID', HttpStatus.UNAUTHORIZED, message);
  }
}

export class SessionNotFoundError extends HevitraError {
  constructor(
    message = 'Session inconnue ou expirée (plus de 24 h) : crée une nouvelle session',
  ) {
    super('SESSION_NOT_FOUND', HttpStatus.UNAUTHORIZED, message);
  }
}

export class SessionExpiredError extends HevitraError {
  constructor(
    message = 'Session inconnue ou expirée (plus de 24 h) : crée une nouvelle session',
  ) {
    super('SESSION_EXPIRED', HttpStatus.UNAUTHORIZED, message);
  }
}

export class SessionQuestionLimitError extends HevitraError {
  constructor(
    message: string,
  ) {
    super('SESSION_QUESTION_LIMIT', HttpStatus.TOO_MANY_REQUESTS, message);
  }
}

/* ---------- Plafond quotidien de la démo ---------- */

export class DailyLlmLimitError extends HevitraError {
  constructor(
    message = 'Limite quotidienne de la démo atteinte',
  ) {
    super('DAILY_LLM_LIMIT', HttpStatus.TOO_MANY_REQUESTS, message);
  }
}

/* ---------- Limitation par IP ---------- */

export class IpRateLimitSessionCreateError extends HevitraError {
  constructor(
    message = 'Trop de créations de sessions depuis cette IP, réessaie dans un instant',
  ) {
    super('IP_RATE_LIMIT_SESSION_CREATE', HttpStatus.TOO_MANY_REQUESTS, message);
  }
}

export class IpRateLimitDocumentUploadError extends HevitraError {
  constructor(
    message = "Trop d'envois de PDF depuis cette IP, réessaie dans un instant",
  ) {
    super('IP_RATE_LIMIT_DOCUMENT_UPLOAD', HttpStatus.TOO_MANY_REQUESTS, message);
  }
}

/* ---------- Fichiers envoyés ---------- */

export class FileMissingError extends HevitraError {
  constructor(
    message = 'Aucun fichier reçu : envoie le PDF dans le champ "file"',
  ) {
    super('FILE_MISSING', HttpStatus.BAD_REQUEST, message);
  }
}

export class FileTooLargeError extends HevitraError {
  constructor(message: string) {
    super('FILE_TOO_LARGE', HttpStatus.PAYLOAD_TOO_LARGE, message);
  }
}

export class FileNotPdfError extends HevitraError {
  constructor(
    message = "Le fichier n'est pas un PDF",
  ) {
    super('FILE_NOT_PDF', HttpStatus.UNSUPPORTED_MEDIA_TYPE, message);
  }
}

/* ---------- Documents par session ---------- */

export class SessionDocumentLimitError extends HevitraError {
  constructor(message: string) {
    super('SESSION_DOCUMENT_LIMIT', HttpStatus.FORBIDDEN, message);
  }
}

/* ---------- PDF ---------- */

export class PdfTooManyPagesError extends HevitraError {
  constructor(message: string) {
    super('PDF_TOO_MANY_PAGES', HttpStatus.UNPROCESSABLE_ENTITY, message);
  }
}

export class PdfNoTextError extends HevitraError {
  constructor(
    message =
      "Ce PDF ne contient pas de texte lisible (PDF scanné ?) : la reconnaissance d'images (OCR) n'est pas prise en charge",
  ) {
    super('PDF_NO_TEXT', HttpStatus.UNPROCESSABLE_ENTITY, message);
  }
}

export class PdfUnreadableError extends HevitraError {
  constructor(message: string) {
    super('PDF_UNREADABLE', HttpStatus.UNPROCESSABLE_ENTITY, message);
  }
}

/* ---------- Questions ---------- */

export class QuestionEmptyError extends HevitraError {
  constructor(
    message = 'La question ne peut pas être vide',
  ) {
    super('QUESTION_EMPTY', HttpStatus.BAD_REQUEST, message);
  }
}

export class QuestionTooLongError extends HevitraError {
  constructor(message: string) {
    super('QUESTION_TOO_LONG', HttpStatus.BAD_REQUEST, message);
  }
}

export class DocumentInvalidError extends HevitraError {
  constructor(
    message = 'Identifiant de document invalide',
  ) {
    super('DOCUMENT_INVALID', HttpStatus.BAD_REQUEST, message);
  }
}

/* ---------- Accès aux documents ---------- */

export class DocumentNotFoundError extends HevitraError {
  constructor(message = 'Document introuvable') {
    super('DOCUMENT_NOT_FOUND', HttpStatus.NOT_FOUND, message);
  }
}

export class DocumentForbiddenError extends HevitraError {
  constructor(message = 'Accès refusé à ce document') {
    super('DOCUMENT_FORBIDDEN', HttpStatus.FORBIDDEN, message);
  }
}

/* ---------- Fournisseur de réponse (LLM) ---------- */

export class LlmUnavailableError extends HevitraError {
  constructor(
    message = 'Service de génération temporairement indisponible',
  ) {
    super('LLM_UNAVAILABLE', HttpStatus.SERVICE_UNAVAILABLE, message);
  }
}

export class LlmRateLimitedError extends HevitraError {
  constructor(
    message = 'Service de réponse temporairement saturé, réessaie dans un instant',
  ) {
    super('LLM_RATE_LIMITED', HttpStatus.TOO_MANY_REQUESTS, message);
  }
}
