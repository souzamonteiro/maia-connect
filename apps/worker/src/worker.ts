import { randomUUID } from 'node:crypto';
import type { ChannelOutboundTransport, TransportProvider } from '@maia/domain';
import type { LlmDecision, LlmGenerateInput } from '@maia/llm';
import {
  ConversationRepository,
  InboxOutboxRepository,
  WorkflowRepository,
  TwilioRepository,
  type SqliteDatabase
} from '@maia/persistence';
import { LocalSimulatorService } from '@maia/simulator';

export interface LlmAdapter {
  generateReply(input: LlmGenerateInput): Promise<LlmDecision>;
}

export class PollingWorker {
  private readonly inboxOutbox: InboxOutboxRepository;
  private readonly conversations: ConversationRepository;
  private readonly workflows: WorkflowRepository;
  private readonly simulator: LocalSimulatorService;
  private readonly transports: Map<TransportProvider, ChannelOutboundTransport>;
  private readonly llm: LlmAdapter | undefined;
  readonly workerId: string;

  constructor(
    private readonly sqlite: SqliteDatabase,
    options?:
      | {
          workerId?: string;
          llm?: LlmAdapter;
          transports?: ChannelOutboundTransport[];
        }
      | string
  ) {
    this.simulator = new LocalSimulatorService(sqlite);
    this.transports = new Map<TransportProvider, ChannelOutboundTransport>();

    if (typeof options === 'string') {
      this.workerId = options;
      this.llm = undefined;
    } else {
      this.workerId = options?.workerId ?? `worker-${randomUUID().slice(0, 8)}`;
      this.llm = options?.llm;
      for (const t of options?.transports ?? []) {
        this.transports.set(t.provider, t);
      }
    }
    if (!this.transports.has('simulator')) {
      this.transports.set('simulator', this.simulator);
    }

    this.inboxOutbox = new InboxOutboxRepository(sqlite);
    this.conversations = new ConversationRepository(sqlite);
    this.workflows = new WorkflowRepository(sqlite);
  }

  /** Synchronous tick for inbox normalization and outbox dispatch. */
  tick(): { inboxProcessed: boolean; outboxDispatched: boolean } {
    let inboxProcessed = false;
    let outboxDispatched = false;

    const inboxItem = this.inboxOutbox.claimNextInbox(this.workerId, 'simulator');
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
      const transport = this.transports.get(outboxItem.provider as TransportProvider);
      if (transport) {
        void transport.dispatch({
          outboxId: outboxItem.id,
          tenantId: outboxItem.tenantId,
          conversationId: outboxItem.conversationId,
          messageId: outboxItem.messageId,
          expectedEpoch: outboxItem.expectedEpoch,
          provider: outboxItem.provider as TransportProvider,
          payloadJson: outboxItem.payloadJson
        });
        outboxDispatched = true;
      }
    }

    return { inboxProcessed, outboxDispatched };
  }

  /** Async tick that evaluates BOT conversations with tenant workflow memory and dispatches outbox. */
  async tickAsync(): Promise<{
    inboxProcessed: boolean;
    botEvaluated: boolean;
    outboxDispatched: boolean;
  }> {
    let inboxProcessed = false;
    let botEvaluated = false;
    let outboxDispatched = false;

    if (this.transports.has('twilio')) {
      const twilio = this.inboxOutbox.claimNextInbox(this.workerId, 'twilio', 30);
      if (twilio) inboxProcessed = new TwilioRepository(this.sqlite).process(twilio, this.workerId);
    }

    const inboxItem = this.inboxOutbox.claimNextInbox(this.workerId, 'simulator');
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
            const wfDef = this.workflows.getActiveDefinition(conv.tenantId);
            const wfInst = wfDef
              ? this.workflows.getOrCreateInstance(conv.tenantId, conv.id, wfDef)
              : null;

            const decision = await this.llm.generateReply({
              conversationId: conv.id,
              history: messages
                .filter((m) => m.actor === 'customer' || m.actor === 'bot' || m.actor === 'human')
                .map((m) => ({
                  role: m.actor as 'customer' | 'bot' | 'human',
                  body: m.body
                })),
              workflowDefinition: wfDef,
              collectedFields: wfInst?.fields ?? null
            });

            if (decision.kind === 'reply') {
              let completed = false;
              if (wfDef && wfInst) {
                const updated = this.workflows.mergeFields({
                  tenantId: conv.tenantId,
                  conversationId: conv.id,
                  extractedFields: decision.response.fields
                });
                if (updated) {
                  const requiredKeys = wfDef.fields.filter((f) => f.required).map((f) => f.key);
                  completed =
                    requiredKeys.length > 0 &&
                    requiredKeys.every(
                      (k) => updated.fields[k] !== null && updated.fields[k] !== undefined
                    );
                  if (completed) {
                    this.workflows.mergeFields({
                      tenantId: conv.tenantId,
                      conversationId: conv.id,
                      extractedFields: {},
                      nextState: 'COMPLETED'
                    });
                  }
                }
              }

              if (completed) {
                const completionBody =
                  wfDef?.completionMessage ??
                  'Obrigado! Recebemos todas as informações e estamos encaminhando seu atendimento para nossa equipe.';
                this.conversations.handoffBySystem({
                  tenantId: conv.tenantId,
                  conversationId: conv.id,
                  expectedEpoch: snapshotEpoch,
                  reason: 'WORKFLOW_COMPLETED',
                  optionalReplyBody: completionBody
                });
              } else {
                this.conversations.enqueueBotReply({
                  tenantId: conv.tenantId,
                  conversationId: conv.id,
                  expectedEpoch: snapshotEpoch,
                  body: decision.response.answer
                });
              }
            } else {
              if (wfDef && wfInst && decision.response?.fields) {
                this.workflows.mergeFields({
                  tenantId: conv.tenantId,
                  conversationId: conv.id,
                  extractedFields: decision.response.fields,
                  nextState: 'HANDOFF'
                });
              }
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

    const outboxItem = this.inboxOutbox.claimNextOutbox(this.workerId, 30, [...this.transports.keys()]);
    if (outboxItem) {
      const transport = this.transports.get(outboxItem.provider as TransportProvider);
      if (transport) {
        await transport.dispatch({
          outboxId: outboxItem.id,
          leaseOwner: this.workerId,
          tenantId: outboxItem.tenantId,
          conversationId: outboxItem.conversationId,
          messageId: outboxItem.messageId,
          expectedEpoch: outboxItem.expectedEpoch,
          provider: outboxItem.provider as TransportProvider,
          payloadJson: outboxItem.payloadJson
        });
        outboxDispatched = true;
      }
    }

    return { inboxProcessed, botEvaluated, outboxDispatched };
  }
}
