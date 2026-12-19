import { HttpStatus } from '@nestjs/common';
import {
  DocumentInvalidError,
  HevitraError,
  QuestionEmptyError,
  QuestionTooLongError,
} from './errors.js';

interface ValidationIssueLike {
  code?: unknown;
  path?: unknown;
  message?: unknown;
}

/* chemin Zod sous forme lisible ("question", "documentId"…) sans dépendre du message */
function issuePath(issue: ValidationIssueLike): string {
  if (!Array.isArray(issue.path)) return '';
  return issue.path
    .map((segment) =>
      segment && typeof segment === 'object' && 'key' in segment
        ? String((segment as { key: unknown }).key)
        : String(segment),
    )
    .join('.');
}

export function validationErrorFromIssue(input: unknown): HevitraError {
  const issue: ValidationIssueLike =
    input && typeof input === 'object' ? (input as ValidationIssueLike) : {};
  const path = issuePath(issue);
  const message =
    typeof issue.message === 'string' ? issue.message : 'Requête invalide';

  if (path === 'question' || path.startsWith('question.')) {
    if (issue.code === 'too_small') return new QuestionEmptyError(message);
    if (issue.code === 'too_big') return new QuestionTooLongError(message);
    return new HevitraError('QUESTION_INVALID', HttpStatus.BAD_REQUEST, message);
  }
  if (path === 'documentId' || path.startsWith('documentId.')) {
    return new DocumentInvalidError(message);
  }
  return new HevitraError('BAD_REQUEST', HttpStatus.BAD_REQUEST, message);
}

/* issues StandardSchema/Zod : on garde le message de la première issue sans préfixe de chemin */
export function validationErrorFromIssues(issues: unknown): HevitraError {
  const first = Array.isArray(issues) ? issues[0] : issues;
  return validationErrorFromIssue(first);
}
