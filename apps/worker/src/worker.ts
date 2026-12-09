import { randomUUID } from 'node:crypto';
import type { LlmDecision, LlmGenerateInput } from '@maia/llm';
import {
  ConversationRepository,
  InboxOutboxRepository,
  type SqliteDatabase
} from '@maia/persistence';
import { LocalSimulatorService } from '@maia/simulator';

export interface LlmAdapter {
  generateReply(input: LlmGenerateInput): Promise<LlmDecision>;
}

export class PollingWorker {
  private readonly inboxOutbox: InboxOutboxRepository;
  private readonly conversations: ConversationRepository;
  private readonly simulator: LocalSimulatorService;
  private readonly llm: LlmAdapter | undefined;
  readonly workerId: string;

  constructor(
    private readonly sqlite: SqliteDatabase,
    options?: { workerId?: string; llm?: LlmAdapter } | string
  ) {
    if (typeof options === 'string') {
      this.workerId = options;
      this.llm = undefined;
    } else {
      this.workerId = options?.workerId ?? `worker-${randomUUID().slice(0, 8)}`;
      this.llm = options?.llm;
    }
    this.inboxOutbox = new InboxOutboxRepository(sqlite);
    this.conversations = new ConversationRepository(sqlite);
    this.simulator = new LocalSimulatorService(sqlite);
  }

  /** Synchronous tick for inbox normalization and outbox dispatch (backward-compatible). */
  tick(): { inboxProcessed: boolean; outboxDispatched: boolean } {
    let inboxProcessed = false;
    let outboxDispatched = false;

    const inboxItem = this.inboxOutbox.claimNextInbox(this.workerId);
    if (inboxItem) {
      try {
        this.simulator.processInboxItem(inboxItem);
        inboxProcessed = true;
      } catch (err) {
        this.inboxOutbox.markInboxFailed(
          inboxItem.id,
          err instanceof Error ? err.name : 'PROCESSING_ERROR',
          true
        );
      }
    }

    const outboxItem = this.inboxOutbox.claimNextOutbox(this.workerId);
    if (outboxItem) {
      this.simulator.dispatchOutboxItem(outboxItem);
      outboxDispatched = true;
    }

    return { inboxProcessed, outboxDispatched };
  }

  /** Async tick that also invokes the configured LLM gateway when a conversation is in BOT state. */
  async tickAsync(): Promise<{
    inboxProcessed: boolean;
    botEvaluated: boolean;
    outboxDispatched: boolean;
  }> {
    let inboxProcessed = false;
    let botEvaluated = false;
    let outboxDispatched = false;

    const inboxItem = this.inboxOutbox.claimNextInbox(this.workerId);
    if (inboxItem) {
      try {
        const result = this.simulator.processInboxItem(inboxItem);
        inboxProcessed = true;

        if (this.llm) {
          const conv = this.conversations.getById(inboxItem.tenantId, result.conversationId);
          if (conv.state === 'BOT') {
            botEvaluated = true;
            const snapshotEpoch = conv.epoch;
            const messages = this.conversations.listMessages(conv.tenantId, conv.id, 0, 20);
            const decision = await this.llm.generateReply({
              conversationId: conv.id,
              history: messages
                .filter((m) => m.actor === 'customer' || m.actor === 'bot' || m.actor === 'human')
                .map((m) => ({
                  role: m.actor as 'customer' | 'bot' | 'human',
                  body: m.body
                }))
            });

            if (decision.kind === 'reply') {
              this.conversations.enqueueBotReply({
                tenantId: conv.tenantId,
                conversationId: conv.id,
                expectedEpoch: snapshotEpoch,
                body: decision.response.answer
              });
            } else {
              this.conversations.handoffBySystem({
                tenantId: conv.tenantId,
                conversationId: conv.id,
                expectedEpoch: snapshotEpoch,
                reason: decision.reason,
                ...(decision.response?.answer
                  ? { optionalReplyBody: decision.response.answer }
                  : {})
              });
            }
          }
        }
      } catch (err) {
        this.inboxOutbox.markInboxFailed(
          inboxItem.id,
          err instanceof Error ? err.name : 'PROCESSING_ERROR',
          true
        );
      }
    }

    const outboxItem = this.inboxOutbox.claimNextOutbox(this.workerId);
    if (outboxItem) {
      this.simulator.dispatchOutboxItem(outboxItem);
      outboxDispatched = true;
    }

    return { inboxProcessed, botEvaluated, outboxDispatched };
  }
}
