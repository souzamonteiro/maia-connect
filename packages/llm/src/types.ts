import type { Locale, RagEvidenceItem, WorkflowDefinition } from '@maia/domain';

export interface QuoteFields {
  quantity: number | null;
  dimensions: string | null;
  application: string | null;
  temperature: string | null;
  finish: string | null;
  artwork: string | null;
  desired_deadline: string | null;
}

export interface ProposedTool {
  name: string;
  args: Record<string, unknown>;
}

export interface AiStructuredResponse {
  intent: string;
  answer: string;
  evidence_ids: string[];
  fields: Record<string, string | number | null>;
  handoff_reason: string | null;
  proposed_tool?: ProposedTool | null;
}

export interface LlmMessageTurn {
  role: 'customer' | 'bot' | 'human';
  body: string;
}

export interface LlmGenerateInput {
  conversationId: string;
  history: LlmMessageTurn[];
  workflowDefinition?: WorkflowDefinition | null;
  collectedFields?: Record<string, string | number | null> | null;
  ragEvidence?: RagEvidenceItem[] | null;
  customerLocale?: Locale;
}

export type LlmDecision =
  | { kind: 'reply'; response: AiStructuredResponse }
  | { kind: 'handoff'; reason: string; response?: AiStructuredResponse };

export interface OllamaConfig {
  baseUrl: string;
  model: string;
  timeoutMs?: number;
  maxTokens?: number;
  circuitBreakerThreshold?: number;
  circuitBreakerCooldownMs?: number;
}

export interface MaiaChatConfig {
  baseUrl: string;
  model: string;
  apiKey?: string | null;
  timeoutMs?: number;
  maxTokens?: number;
  circuitBreakerThreshold?: number;
  circuitBreakerCooldownMs?: number;
}
