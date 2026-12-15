import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { LlmQuotaService } from '../llm/llm-quota.service.js';
import { LLM_PROVIDER, type LlmProvider } from '../llm/llm.types.js';
import { RetrievalService } from '../retrieval/retrieval.service.js';
import type { RetrievedChunk } from '../retrieval/retrieval.types.js';
import { SessionsService } from '../sessions/sessions.service.js';
import { buildQuestionPrompt, orderChunksForPrompt, selectCitedSources, type SelectedSource } from './prompt.js';
import { type AskQuestionInput, type AskQuestionResponse, NOT_FOUND_ANSWER } from './question.types.js';

@Injectable()
export class QuestionsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly sessions: SessionsService,
    private readonly retrieval: RetrievalService,
    private readonly quota: LlmQuotaService,
    @Inject(LLM_PROVIDER) private readonly llm: LlmProvider,
  ) {}

  async ask(sessionId: string, input: AskQuestionInput): Promise<AskQuestionResponse> {
    const remainingQuestions = await this.sessions.consumeQuestion(sessionId);

    let chunks: RetrievedChunk[];
    try {
      chunks = await this.retrieval.findRelevantChunks({
        documentId: input.documentId,
        sessionId,
        question: input.question,
      });
    } catch (error) {
      await this.sessions.refundQuestion(sessionId);
      throw error;
    }

    /* aucun passage pertinent : réponse fixe sans appel LLM (question comptée pour protéger le CPU) */
    if (chunks.length === 0) {
      await this.saveQuestion(sessionId, input.documentId, input.question, NOT_FOUND_ANSWER, []);
      return { answer: NOT_FOUND_ANSWER, sources: [], remainingQuestions };
    }

    if (!(await this.quota.hasRemaining())) {
      await this.sessions.refundQuestion(sessionId);
      throw new HttpException('Limite quotidienne de la démo atteinte', HttpStatus.TOO_MANY_REQUESTS);
    }

    const ordered = orderChunksForPrompt(chunks);
    const messages = buildQuestionPrompt(ordered, input.question);

    let answer: string;
    try {
      answer = await this.llm.generate(messages);
    } catch (error) {
      await this.sessions.refundQuestion(sessionId);
      throw error;
    }

    const selected = selectCitedSources(answer, ordered);
    await this.saveQuestion(sessionId, input.documentId, input.question, answer, selected);

    return {
      answer,
      sources: selected.map((item) => item.source),
      remainingQuestions,
    };
  }

  private async saveQuestion(
    sessionId: string,
    documentId: string,
    question: string,
    answer: string,
    selected: SelectedSource[],
  ): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const [row] = await manager.query<{ id: string }[]>(
        `INSERT INTO questions (session_id, document_id, question, answer)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [sessionId, documentId, question, answer],
      );
      if (selected.length === 0) return;

      const params: unknown[] = [row.id];
      const values = selected.map((item) => {
        params.push(item.chunk.id);
        return `($1, $${params.length})`;
      });
      await manager.query(
        `INSERT INTO question_sources (question_id, chunk_id) VALUES ${values.join(', ')}`,
        params,
      );
    });
  }
}
