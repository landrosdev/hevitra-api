import { z } from 'zod';

export const MAX_QUESTION_CHARS = 500;
export const MAX_EXCERPT_CHARS = 200;
export const NOT_FOUND_ANSWER = 'Je ne trouve pas cette information dans le document.';

export const askQuestionSchema = z.object({
  documentId: z.string().uuid('Identifiant de document invalide'),
  question: z
    .string()
    .transform((value) => value.trim())
    .pipe(
      z
        .string()
        .min(1, 'La question ne peut pas être vide')
        .max(MAX_QUESTION_CHARS, `La question ne doit pas dépasser ${MAX_QUESTION_CHARS} caractères`),
    ),
});

export type AskQuestionInput = z.infer<typeof askQuestionSchema>;

export interface QuestionSourceView {
  number: number;
  page: number | null;
  excerpt: string;
}

export interface AskQuestionResponse {
  answer: string;
  sources: QuestionSourceView[];
  remainingQuestions: number;
}
