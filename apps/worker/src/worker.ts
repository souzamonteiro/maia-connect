import { randomUUID } from 'node:crypto';
import type { ChannelOutboundTransport, RagEvidenceItem, TransportProvider } from '@maia/domain';
import { DEFAULT_COMPLETION_MESSAGES, type LlmDecision, type LlmGenerateInput } from '@maia/llm';
import {
  ConversationRepository,
  InboxOutboxRepository,
  RagRepository,
  TwilioRepository,
  WhatsAppRepository,
  WorkflowExportRepository,
  WorkflowRepository,
  type SqliteDatabase
} from '@maia/persistence';
import { LocalSimulatorService } from '@maia/simulator';

export interface LlmAdapter {
  generateReply(input: LlmGenerateInput): Promise<LlmDecision>;
}

export interface RagRetriever {
  search(params: {
    query: string;
    collectionId: string | null | undefined;
    topK?: number;
    minScore?: number;
  }): Promise<RagEvidenceItem[]>;
}

export class PollingWorker {
  private readonly inboxOutbox: InboxOutboxRepository;
  private readonly conversations: ConversationRepository;
  private readonly workflows: WorkflowRepository;
  private readonly workflowExports: WorkflowExportRepository;
  private readonly ragRepo: RagRepository;
  private readonly whatsappRepo: WhatsAppRepository;
  private readonly twilioRepo: TwilioRepository;
  private readonly simulator: LocalSimulatorService;
  private readonly transports: Map<TransportProvider, ChannelOutboundTransport>;
  private readonly llm: LlmAdapter | undefined;
  private readonly rag: RagRetriever | undefined;
  private readonly exportHttp: typeof fetch;
  private readonly allowInsecureExportWebhook: boolean;
  readonly workerId: string;

  constructor(
    private readonly sqlite: SqliteDatabase,
    options?:
      | {
          workerId?: string;
          llm?: LlmAdapter;
          rag?: RagRetriever;
          transports?: ChannelOutboundTransport[];
          exportHttp?: typeof fetch;
          allowInsecureExportWebhook?: boolean;
        }
      | string
  ) {
    this.simulator = new LocalSimulatorService(sqlite);
    this.transports = new Map<TransportProvider, ChannelOutboundTransport>();

    if (typeof options === 'string') {
      this.workerId = options;
      this.llm = undefined;
      this.rag = undefined;
      this.exportHttp = fetch;
      this.allowInsecureExportWebhook = process.env.ALLOW_INSECURE_EXPORT_WEBHOOK === 'true';
    } else {
      this.workerId = options?.workerId ?? `worker-${randomUUID().slice(0, 8)}`;
      this.llm = options?.llm;
      this.rag = options?.rag;
      this.exportHttp = options?.exportHttp ?? fetch;
      this.allowInsecureExportWebhook =
        options?.allowInsecureExportWebhook ?? process.env.ALLOW_INSECURE_EXPORT_WEBHOOK === 'true';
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
    this.workflowExports = new WorkflowExportRepository(sqlite);
    this.ragRepo = new RagRepository(sqlite);
    this.whatsappRepo = new WhatsAppRepository(sqlite);
    this.twilioRepo = new TwilioRepository(sqlite);
  }

  private async evaluateBotConversation(tenantId: string, conversationId: string): Promise<boolean> {
    if (!this.llm) return false;

    const conv = this.conversations.getById(tenantId, conversationId);
    if (conv.state !== 'BOT') return false;

    const snapshotEpoch = conv.epoch;
    const messages = this.conversations.listMessages(conv.tenantId, conv.id, 0, 20);
    const wfDef = this.workflows.getActiveDefinition(conv.tenantId);
    const wfInst = wfDef
      ? this.workflows.getOrCreateInstance(conv.tenantId, conv.id, wfDef)
      : null;

    let ragEvidence: RagEvidenceItem[] = [];
    if (this.rag) {
      const ragConfig = this.ragRepo.getConfig(conv.tenantId);
      if (ragConfig.enabled && ragConfig.collectionId) {
        const lastCustomerMsgs = messages
          .filter((m) => m.actor === 'customer')
          .slice(-2)
          .map((m) => m.body)
          .join('\n');
        if (lastCustomerMsgs.trim()) {
          ragEvidence = await this.rag.search({
            query: lastCustomerMsgs,
            collectionId: ragConfig.collectionId,
            topK: ragConfig.topK,
            minScore: ragConfig.minScore
          });
        }
      }
    }

    const decision = await this.llm.generateReply({
      conversationId: conv.id,
      history: messages
        .filter((m) => m.actor === 'customer' || m.actor === 'bot' || m.actor === 'human')
        .map((m) => ({
          role: m.actor as 'customer' | 'bot' | 'human',
          body: m.body
        })),
      workflowDefinition: wfDef,
      collectedFields: wfInst?.fields ?? null,
      ragEvidence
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
          wfDef?.completionMessage ?? DEFAULT_COMPLETION_MESSAGES['pt-BR'];
        const handedOff = this.conversations.handoffBySystem({
          tenantId: conv.tenantId,
          conversationId: conv.id,
          expectedEpoch: snapshotEpoch,
          reason: 'WORKFLOW_COMPLETED',
          optionalReplyBody: completionBody,
          ...(wfDef?.targetDepartment ? { department: wfDef.targetDepartment } : {})
        });
        if (handedOff && wfDef?.exportOnComplete !== false) {
          this.workflowExports.enqueueDelivery({
            tenantId: conv.tenantId,
            conversationId: conv.id,
            eventType: 'workflow.completed'
          });
        }
      } else {
        const enqueued = this.conversations.enqueueBotReply({
          tenantId: conv.tenantId,
          conversationId: conv.id,
          expectedEpoch: snapshotEpoch,
          body: decision.response.answer
        });
        if (enqueued.accepted && enqueued.messageId && ragEvidence.length > 0) {
          const citedIds = new Set(decision.response.evidence_ids);
          const toStore =
            citedIds.size > 0
              ? ragEvidence.filter((e) => citedIds.has(e.evidenceId))
              : ragEvidence.slice(0, 3);
          this.ragRepo.recordMessageEvidence({
            tenantId: conv.tenantId,
            conversationId: conv.id,
            messageId: enqueued.messageId,
            items: toStore
          });
        }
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
      const handoffDept = wfDef?.handoffDepartment ?? wfDef?.targetDepartment ?? null;
      const handedOff = this.conversations.handoffBySystem({
        tenantId: conv.tenantId,
        conversationId: conv.id,
        expectedEpoch: snapshotEpoch,
        reason: decision.reason,
        ...(handoffDept ? { department: handoffDept } : {}),
        ...(decision.response?.answer
          ? { optionalReplyBody: decision.response.answer }
          : {})
      });
      if (handedOff && wfDef && wfInst) {
        this.workflowExports.enqueueDelivery({
          tenantId: conv.tenantId,
          conversationId: conv.id,
          eventType: 'workflow.handoff'
        });
      }
    }

    return true;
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

    if (this.transports.has('whatsapp')) {
      const waItem = this.inboxOutbox.claimNextInbox(this.workerId, 'whatsapp', 30);
      if (waItem) {
        try {
          const result = this.whatsappRepo.processInboxItem(waItem, this.workerId);
          if (result.kind === 'message') {
            inboxProcessed = true;
            if (await this.evaluateBotConversation(waItem.tenantId, result.conversationId)) {
              botEvaluated = true;
            }
          } else if (result.kind === 'status') {
            inboxProcessed = true;
          }
        } catch (err) {
          this.inboxOutbox.markInboxFailed(
            waItem.id,
            err instanceof Error ? err.name : 'PROCESSING_ERROR',
            true
          );
        }
      }
    }

    if (this.transports.has('twilio')) {
      const twilioItem = this.inboxOutbox.claimNextInbox(this.workerId, 'twilio', 30);
      if (twilioItem) {
        try {
          const res = this.twilioRepo.process(twilioItem, this.workerId);
          if (res.processed) {
            inboxProcessed = true;
            if (res.conversationId && (await this.evaluateBotConversation(twilioItem.tenantId, res.conversationId))) {
              botEvaluated = true;
            }
          }
        } catch (err) {
          this.inboxOutbox.markInboxFailed(
            twilioItem.id,
            err instanceof Error ? err.name : 'PROCESSING_ERROR',
            true
          );
        }
      }
    }

    const inboxItem = this.inboxOutbox.claimNextInbox(this.workerId, 'simulator');
    if (inboxItem) {
      try {
        const result = this.simulator.processInboxItem(inboxItem);
        inboxProcessed = true;
        if (await this.evaluateBotConversation(inboxItem.tenantId, result.conversationId)) {
          botEvaluated = true;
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

    await this.workflowExports.dispatchNextPending(this.exportHttp, {
      allowInsecureHttp: this.allowInsecureExportWebhook
    });

    return { inboxProcessed, botEvaluated, outboxDispatched };
  }
}
