import type { LlmDecision, LlmGenerateInput, OllamaConfig } from './types.js';
import { buildLlmMessages } from './prompt.js';
import { buildWorkflowResponseSchema, validateAndEvaluateAiOutput } from './validator.js';

const OLLAMA_FORMAT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['intent', 'answer', 'evidence_ids', 'fields', 'handoff_reason'],
  properties: {
    intent: { type: 'string' },
    answer: { type: 'string' },
    evidence_ids: { type: 'array', items: { type: 'string' } },
    fields: {
      type: 'object',
      additionalProperties: false,
      required: [
        'quantity',
        'dimensions',
        'application',
        'temperature',
        'finish',
        'artwork',
        'desired_deadline'
      ],
      properties: {
        quantity: { type: ['integer', 'null'] },
        dimensions: { type: ['string', 'null'] },
        application: { type: ['string', 'null'] },
        temperature: { type: ['string', 'null'] },
        finish: { type: ['string', 'null'] },
        artwork: { type: ['string', 'null'] },
        desired_deadline: { type: ['string', 'null'] }
      }
    },
    handoff_reason: { type: ['string', 'null'] }
  }
} as const;

export class OllamaGateway {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly maxTokens: number;
  private readonly threshold: number;
  private readonly cooldownMs: number;
  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;

  constructor(config: OllamaConfig) {
    const parsed = new URL(config.baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('OLLAMA_BASE_URL must use http or https');
    }
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.model = config.model;
    this.timeoutMs = config.timeoutMs ?? 45000;
    this.maxTokens = config.maxTokens ?? 1024;
    this.threshold = config.circuitBreakerThreshold ?? 3;
    this.cooldownMs = config.circuitBreakerCooldownMs ?? 30000;
  }

  getModel(): string {
    return this.model;
  }

  isCircuitOpen(now = Date.now()): boolean {
    return now < this.circuitOpenUntil;
  }

  async generateReply(input: LlmGenerateInput): Promise<LlmDecision> {
    if (this.isCircuitOpen()) {
      return { kind: 'handoff', reason: 'LLM_CIRCUIT_OPEN' };
    }

    const { messages, allowedEvidenceIds } = buildLlmMessages(input);
    const ollamaSchema = input.workflowDefinition
      ? buildWorkflowResponseSchema(input.workflowDefinition.fields, { forOllamaGrammar: true })
      : OLLAMA_FORMAT_SCHEMA;

    try {
      const response = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
        body: JSON.stringify({
          model: this.model,
          stream: false,
          format: ollamaSchema,
          options: {
            num_predict: this.maxTokens,
            temperature: 0.2
          },
          messages
        })
      });

      if (!response.ok) {
        this.recordFailure();
        return { kind: 'handoff', reason: `OLLAMA_HTTP_${response.status}` };
      }

      const data = (await response.json()) as { message?: { content?: string } };
      const content = data.message?.content;
      if (!content) {
        this.recordFailure();
        return { kind: 'handoff', reason: 'OLLAMA_EMPTY_RESPONSE' };
      }

      this.consecutiveFailures = 0;
      this.circuitOpenUntil = 0;
      return validateAndEvaluateAiOutput(content, input.workflowDefinition?.fields, allowedEvidenceIds, {
        collectedFields: input.collectedFields ?? null,
        ...(input.customerLocale ? { locale: input.customerLocale } : {})
      });
    } catch {
      this.recordFailure();
      return { kind: 'handoff', reason: 'LLM_UNAVAILABLE' };
    }
  }

  private recordFailure(): void {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.threshold) {
      this.circuitOpenUntil = Date.now() + this.cooldownMs;
    }
  }
}
