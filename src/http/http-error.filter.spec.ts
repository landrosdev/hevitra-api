import { ArgumentsHost, HttpException, HttpStatus } from '@nestjs/common';
import type { Response } from 'express';
import { UniformHttpErrorFilter } from './http-error.filter.js';
import {
  DailyLlmLimitError,
  DocumentForbiddenError,
  DocumentInvalidError,
  DocumentNotFoundError,
  FileMissingError,
  FileNotPdfError,
  FileTooLargeError,
  HevitraError,
  IpRateLimitDocumentUploadError,
  IpRateLimitSessionCreateError,
  LlmRateLimitedError,
  LlmUnavailableError,
  PdfNoTextError,
  PdfTooManyPagesError,
  PdfUnreadableError,
  QuestionEmptyError,
  QuestionTooLongError,
  SessionDocumentLimitError,
  SessionExpiredError,
  SessionInvalidError,
  SessionMissingError,
  SessionNotFoundError,
  SessionQuestionLimitError,
} from './errors.js';

function captureResponse() {
  const json = vi.fn((_object: unknown) => response);
  const status = vi.fn((code: number) => {
    response.statusCode = code;
    return response;
  });
  const response = { statusCode: 0, headersSent: false, json, status } as unknown as Response;
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => ({ header: vi.fn() }),
    }),
  } as unknown as ArgumentsHost;
  return { response, status, json, host };
}

const filter = new UniformHttpErrorFilter();

describe('UniformHttpErrorFilter (codes d’erreur stables)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    /* session manquante / invalide / introuvable / expirée (401 partagé, 4 codes distincts) */
    [new SessionMissingError(), 401, 'SESSION_MISSING'],
    [new SessionInvalidError(), 401, 'SESSION_INVALID'],
    [new SessionNotFoundError(), 401, 'SESSION_NOT_FOUND'],
    [new SessionExpiredError(), 401, 'SESSION_EXPIRED'],
    /* limite de questions de session */
    [
      new SessionQuestionLimitError('Limite de 10 questions atteinte pour cette session'),
      429,
      'SESSION_QUESTION_LIMIT',
    ],
    /* plafond quotidien de la démo */
    [new DailyLlmLimitError(), 429, 'DAILY_LLM_LIMIT'],
    /* limitation par IP : deux codes distincts pour le même statut 429 */
    [new IpRateLimitSessionCreateError(), 429, 'IP_RATE_LIMIT_SESSION_CREATE'],
    [new IpRateLimitDocumentUploadError(), 429, 'IP_RATE_LIMIT_DOCUMENT_UPLOAD'],
    /* fichiers */
    [new FileMissingError(), 400, 'FILE_MISSING'],
    [new FileTooLargeError('Fichier trop volumineux : le maximum est de 4 Mo'), 413, 'FILE_TOO_LARGE'],
    [new FileNotPdfError(), 415, 'FILE_NOT_PDF'],
    /* documents par session */
    [
      new SessionDocumentLimitError('Limite de 3 documents par session atteinte'),
      403,
      'SESSION_DOCUMENT_LIMIT',
    ],
    /* PDF */
    [new PdfTooManyPagesError('Le PDF a 11 pages : le maximum est de 10 pages'), 422, 'PDF_TOO_MANY_PAGES'],
    [new PdfNoTextError(), 422, 'PDF_NO_TEXT'],
    [new PdfUnreadableError('PDF illisible ou corrompu'), 422, 'PDF_UNREADABLE'],
    /* questions */
    [new QuestionEmptyError(), 400, 'QUESTION_EMPTY'],
    [new QuestionTooLongError('La question ne doit pas dépasser 500 caractères'), 400, 'QUESTION_TOO_LONG'],
    [new DocumentInvalidError(), 400, 'DOCUMENT_INVALID'],
    /* accès aux documents */
    [new DocumentNotFoundError(), 404, 'DOCUMENT_NOT_FOUND'],
    [new DocumentForbiddenError(), 403, 'DOCUMENT_FORBIDDEN'],
    /* fournisseur de réponse */
    [new LlmUnavailableError(), 503, 'LLM_UNAVAILABLE'],
    [new LlmRateLimitedError(), 429, 'LLM_RATE_LIMITED'],
  ])(
    'renvoie le code %s avec le statusCode et le message inchangés',
    (exception: HevitraError, expectedStatus: number, expectedCode: string) => {
      const { status, json, host } = captureResponse();
      filter.catch(exception, host);
      expect(status).toHaveBeenCalledTimes(1);
      expect(status.mock.calls[0]?.[0]).toBe(expectedStatus);
      expect(json).toHaveBeenCalledWith({
        statusCode: expectedStatus,
        message: exception.message,
        code: expectedCode,
      });
    },
  );

  it('une exception HttpException classique (message texte) conserve son format sans code', () => {
    const { json, host } = captureResponse();
    filter.catch(
      new HttpException('Ancien message texte', HttpStatus.BAD_REQUEST),
      host,
    );
    expect(json).toHaveBeenCalledWith({
      statusCode: 400,
      message: 'Ancien message texte',
    });
  });

  it('une erreur non gérée renvoie 500 avec le code INTERNAL_ERROR, sans le message d’origine', () => {
    const { status, json, host } = captureResponse();
    filter.catch(new Error('détail interne qui ne doit pas fuiter'), host);
    expect(status).toHaveBeenCalledTimes(1);
    expect(status.mock.calls[0]?.[0]).toBe(500);
    expect(json).toHaveBeenCalledWith({
      statusCode: 500,
      message: 'Erreur interne du serveur',
      code: 'INTERNAL_ERROR',
    });
  });

  describe('issues de validation Zod (StandardSchemaValidationPipe)', () => {
    it('question vide : QUESTION_EMPTY', () => {
      const { json, host } = captureResponse();
      const exception = new HttpException(
        [{ code: 'too_small', path: ['question'], message: 'La question ne peut pas être vide', minimum: 1 }],
        HttpStatus.BAD_REQUEST,
      );
      filter.catch(exception, host);
      expect(json).toHaveBeenCalledWith({
        statusCode: 400,
        message: 'La question ne peut pas être vide',
        code: 'QUESTION_EMPTY',
      });
    });

    it('question trop longue : QUESTION_TOO_LONG', () => {
      const { json, host } = captureResponse();
      const exception = new HttpException(
        [{ code: 'too_big', path: ['question'], message: 'La question ne doit pas dépasser 500 caractères', maximum: 500 }],
        HttpStatus.BAD_REQUEST,
      );
      filter.catch(exception, host);
      expect(json).toHaveBeenCalledWith({
        statusCode: 400,
        message: 'La question ne doit pas dépasser 500 caractères',
        code: 'QUESTION_TOO_LONG',
      });
    });

    it('identifiant de document invalide : DOCUMENT_INVALID', () => {
      const { json, host } = captureResponse();
      const exception = new HttpException(
        [{ code: 'invalid_type', path: ['documentId'], message: 'Identifiant de document invalide' }],
        HttpStatus.BAD_REQUEST,
      );
      filter.catch(exception, host);
      expect(json).toHaveBeenCalledWith({
        statusCode: 400,
        message: 'Identifiant de document invalide',
        code: 'DOCUMENT_INVALID',
      });
    });

    it('issue sans code reconnaissable : BAD_REQUEST', () => {
      const { json, host } = captureResponse();
      const exception = new HttpException(
        [{ code: 'custom', path: ['autre'], message: 'Autre erreur' }],
        HttpStatus.BAD_REQUEST,
      );
      filter.catch(exception, host);
      expect(json).toHaveBeenCalledWith({
        statusCode: 400,
        message: 'Autre erreur',
        code: 'BAD_REQUEST',
      });
    });

    it('corps Nest standard avec message tableau : code BAD_REQUEST et message texte', () => {
      const { json, host } = captureResponse();
      const exception = new HttpException(
        {
          statusCode: 400,
          error: 'Bad Request',
          message: ['autre: erreur de validation'],
        },
        HttpStatus.BAD_REQUEST,
      );
      filter.catch(exception, host);
      expect(json).toHaveBeenCalledWith({
        statusCode: 400,
        message: 'autre: erreur de validation',
        code: 'BAD_REQUEST',
      });
    });

    it('corps Nest standard avec message texte : message conservé et code BAD_REQUEST', () => {
      const { json, host } = captureResponse();
      const exception = new HttpException(
        {
          statusCode: 400,
          error: 'Bad Request',
          message: 'Unexpected end of JSON input',
        },
        HttpStatus.BAD_REQUEST,
      );
      filter.catch(exception, host);
      expect(json).toHaveBeenCalledWith({
        statusCode: 400,
        message: 'Unexpected end of JSON input',
        code: 'BAD_REQUEST',
      });
    });
  });

  it('corps JSON illisible : 400 avec code BAD_REQUEST', () => {
    const { status, json, host } = captureResponse();
    const exception = Object.assign(new Error('parse'), { status: 400 });
    filter.catch(exception, host);
    expect(status).toHaveBeenCalledWith(400);
    expect(json).toHaveBeenCalledWith({
      statusCode: 400,
      message: 'Corps de la requête invalide',
      code: 'BAD_REQUEST',
    });
  });
});
