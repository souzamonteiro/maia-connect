import type { LlmDecision, LlmGenerateInput, MaiaChatConfig } from './types.js';
import { buildLlmMessages, stripOptionalJsonFences } from './prompt.js';
import { validateAndEvaluateAiOutput } from './validator.js';

/**
 * OpenAI-compatible inference adapter for Maia Chat (POST /v1/chat/completions).
 * Enforces timeouts, circuit breaking, strict schema validation, and grounded citations.
 */
export class MaiaChatGateway {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKey: string | null;
  private readonly timeoutMs: number;
  private readonly maxTokens: number;
  private readonly threshold: number;
  private readonly cooldownMs: number;
  private readonly http: typeof fetch;
  private consecutiveFailures = 0;
  private circuitOpenUntil = 0;

  constructor(config: MaiaChatConfig, http: typeof fetch = fetch) {
    const parsed = new URL(config.baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('MAIA_CHAT_BASE_URL must use http or https');
    }
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.model = config.model;
    this.apiKey = config.apiKey?.trim() || null;
    this.timeoutMs = config.timeoutMs ?? 45_000;
    this.maxTokens = config.maxTokens ?? 1024;
    this.threshold = config.circuitBreakerThreshold ?? 3;
    this.cooldownMs = config.circuitBreakerCooldownMs ?? 30_000;
    this.http = http;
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

    const { messages, allowedEvidenceIds } = buildLlmMessages(input, {
      includeJsonFormatReminder: true
    });

    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.apiKey) {
      headers.authorization = `Bearer ${this.apiKey}`;
    }

    try {
      const response = await this.http(`${this.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        redirect: 'error',
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
        body: JSON.stringify({
          model: this.model,
          stream: false,
          temperature: 0.2,
          max_tokens: this.maxTokens,
          messages
        })
      });

      if (!response.ok) {
        this.recordFailure();
        return { kind: 'handoff', reason: `MAIA_CHAT_HTTP_${response.status}` };
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const rawContent = data.choices?.[0]?.message?.content;
      if (!rawContent || !rawContent.trim()) {
        this.recordFailure();
        return { kind: 'handoff', reason: 'MAIA_CHAT_EMPTY_RESPONSE' };
      }

      this.consecutiveFailures = 0;
      this.circuitOpenUntil = 0;
      const cleaned = stripOptionalJsonFences(rawContent);
      return validateAndEvaluateAiOutput(
        cleaned,
        input.workflowDefinition?.fields,
        allowedEvidenceIds,
        {
          collectedFields: input.collectedFields ?? null,
          ...(input.customerLocale ? { locale: input.customerLocale } : {})
        }
      );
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
