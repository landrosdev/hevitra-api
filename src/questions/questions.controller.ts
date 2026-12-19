import { Body, Controller, Post, StandardSchemaValidationPipe, UseGuards, UsePipes } from '@nestjs/common';
import { validationErrorFromIssues } from '../http/validation-errors.js';
import { CurrentSession, SessionGuard } from '../sessions/session.guard.js';
import type { ActiveSession } from '../sessions/session.types.js';
import { type AskQuestionInput, type AskQuestionResponse, askQuestionSchema } from './question.types.js';
import { QuestionsService } from './questions.service.js';

@Controller('questions')
@UseGuards(SessionGuard)
export class QuestionsController {
  constructor(private readonly questions: QuestionsService) {}

  @Post()
  @UsePipes(
    new StandardSchemaValidationPipe({
      exceptionFactory: validationErrorFromIssues,
    }),
  )
  ask(
    @CurrentSession() session: ActiveSession,
    @Body({ schema: askQuestionSchema }) body: AskQuestionInput,
  ): Promise<AskQuestionResponse> {
    return this.questions.ask(session.id, body);
  }
}
