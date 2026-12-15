export type LlmRole = 'system' | 'user' | 'assistant';

export interface LlmMessage {
  role: LlmRole;
  content: string;
}

/* jeton d'injection : changer de fournisseur ne modifie aucun appelant */
export const LLM_PROVIDER = Symbol('LLM_PROVIDER');

export interface LlmProvider {
  generate(messages: LlmMessage[]): Promise<string>;
}
