import { randomUUID } from 'node:crypto';
import {
  validateSimulatorInbound,
  type SimulatorInboundPayload
} from '@maia/contracts';
import {
  initialConversationState,
  NotFoundError,
  ValidationError,
  type ChannelOutboundTransport,
  type ConversationState,
  type OutboundDispatchRequest,
  type OutboundDispatchResult
} from '@maia/domain';
import {
  ChannelRepository,
  ContactRepository,
  InboxOutboxRepository,
  TenantRepository,
  type InboxItem,
  type OutboxItem,
  type SqliteDatabase
} from '@maia/persistence';

export interface SimulatorDispatchOptions {
  /** Simulates an ambiguous network timeout after external call (marks UNKNOWN). */
  simulateAmbiguousTimeout?: boolean;
}

export class LocalSimulatorService implements ChannelOutboundTransport {
  readonly provider = 'simulator' as const;
  private readonly channels: ChannelRepository;
  private readonly contacts: ContactRepository;
  private readonly tenants: TenantRepository;
  private readonly inboxOutbox: InboxOutboxRepository;

  constructor(private readonly sqlite: SqliteDatabase) {
    this.channels = new ChannelRepository(sqlite);
    this.contacts = new ContactRepository(sqlite);
    this.tenants = new TenantRepository(sqlite);
    this.inboxOutbox = new InboxOutboxRepository(sqlite);
  }

  /**
   * Injects a simulated inbound event into the durable inbox table.
   * Channel must belong to the authenticated tenant.
   */
  injectInbound(
    tenantId: string,
    rawPayload: unknown
  ): { inboxId: string; duplicated: boolean } {
    const check = validateSimulatorInbound(rawPayload);
    if (!check.valid) {
      throw new ValidationError(`Invalid simulator payload: ${check.errors.join('; ')}`);
    }
    const payload = rawPayload as SimulatorInboundPayload;
    const channel = this.channels.findByTenantAndNumber(
      tenantId,
      'simulator',
      payload.channel_external_number
    );
    if (!channel) {
      throw new NotFoundError(
        `Simulator channel "${payload.channel_external_number}" not found for tenant`,
        'CHANNEL_NOT_FOUND'
      );
    }

    const res = this.inboxOutbox.enqueueInbox({
      tenantId,
      provider: 'simulator',
      account: channel.externalAccount,
      eventKey: payload.event_key,
      payload: {
        ...payload,
        channel_id: channel.id
      }
    });

    return { inboxId: res.id, duplicated: res.duplicated };
  }

  /**
   * Normalizes a claimed inbox item into contact, conversation, and message atomically.
   */
  processInboxItem(item: InboxItem): {
    conversationId: string;
    messageId: string;
    seq: number;
  } {
    const parsed = JSON.parse(item.payloadJson) as SimulatorInboundPayload & { channel_id: string };
    const now = parsed.occurred_at ?? new Date().toISOString();

    return this.sqlite.withImmediateTransaction((db) => {
      const tenant = this.tenants.getById(item.tenantId);
      if (!tenant) {
        throw new NotFoundError('Tenant not found', 'TENANT_NOT_FOUND');
      }

      const { contact } = this.contacts.findOrCreateByIdentity(
        {
          tenantId: item.tenantId,
          provider: 'simulator',
          scope: parsed.contact_identity.scope ?? item.account,
          type: parsed.contact_identity.type,
          value: parsed.contact_identity.value,
          displayName: parsed.contact_identity.display_name ?? null,
          verified: true
        },
        db
      );

      let convRow = db
        .prepare(
          `SELECT id, state, epoch, seq FROM conversations
           WHERE tenant_id = ? AND channel_id = ? AND contact_id = ? AND state != 'CLOSED'
           ORDER BY created_at DESC LIMIT 1`
        )
        .get(item.tenantId, parsed.channel_id, contact.id) as
        | { id: string; state: ConversationState; epoch: number; seq: number }
        | undefined;

      let conversationId: string;
      let nextSeq: number;

      if (!convRow) {
        conversationId = randomUUID();
        nextSeq = 1;
        const initialState = initialConversationState(tenant.automationEnabled);
        db.prepare(
          `INSERT INTO conversations (
            id, tenant_id, channel_id, contact_id, state, epoch, seq,
            assigned_user_id, department, last_customer_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 1, ?, NULL, NULL, ?, ?, ?)`
        ).run(
          conversationId,
          item.tenantId,
          parsed.channel_id,
          contact.id,
          initialState,
          nextSeq,
          now,
          now,
          now
        );
      } else {
        conversationId = convRow.id;
        nextSeq = convRow.seq + 1;
        db.prepare(
          `UPDATE conversations
           SET seq = ?, last_customer_at = ?, updated_at = ?
           WHERE tenant_id = ? AND id = ?`
        ).run(nextSeq, now, now, item.tenantId, conversationId);
      }

      const messageId = randomUUID();
      db.prepare(
        `INSERT INTO messages (
          id, tenant_id, conversation_id, seq, direction, actor, body,
          provider_message_id, client_request_id, created_at
        ) VALUES (?, ?, ?, ?, 'inbound', 'customer', ?, ?, NULL, ?)`
      ).run(
        messageId,
        item.tenantId,
        conversationId,
        nextSeq,
        parsed.body,
        `sim_in_${item.eventKey}`,
        now
      );

      this.inboxOutbox.markInboxProcessed(item.id, db);

      return { conversationId, messageId, seq: nextSeq };
    });
  }

  /** Implements ChannelOutboundTransport so the worker stays decoupled from simulator details. */
  dispatch(request: OutboundDispatchRequest): OutboundDispatchResult {
    return this.dispatchOutboxItem({
      id: request.outboxId,
      tenantId: request.tenantId,
      conversationId: request.conversationId,
      messageId: request.messageId,
      expectedEpoch: request.expectedEpoch,
      provider: request.provider,
      payloadJson: request.payloadJson,
      state: 'SENDING',
      attempts: 1,
      providerMessageId: null
    });
  }

  /**
   * Dispatches a claimed outbox item in local simulator mode.
   * Revalidates epoch before confirming delivery; ambiguous timeout yields UNKNOWN.
   */
  dispatchOutboxItem(
    item: OutboxItem,
    options: SimulatorDispatchOptions = {}
  ): { state: 'ACCEPTED' | 'CANCELLED' | 'UNKNOWN'; providerMessageId: string | null } {
    return this.sqlite.withImmediateTransaction((db) => {
      const outbox = db.prepare(
        `SELECT state, provider_message_id FROM outbox
         WHERE tenant_id = ? AND id = ? AND conversation_id = ? AND message_id = ?
           AND expected_epoch = ? AND provider = 'simulator'`
      ).get(item.tenantId, item.id, item.conversationId, item.messageId, item.expectedEpoch) as
        | { state: OutboxItem['state']; provider_message_id: string | null }
        | undefined;
      if (outbox?.state === 'ACCEPTED' || outbox?.state === 'UNKNOWN' || outbox?.state === 'CANCELLED') {
        return { state: outbox.state, providerMessageId: outbox.provider_message_id };
      }
      if (outbox?.state !== 'SENDING') {
        return { state: 'CANCELLED', providerMessageId: null };
      }

      const now = new Date().toISOString();
      const conv = db
        .prepare(`SELECT epoch FROM conversations WHERE tenant_id = ? AND id = ?`)
        .get(item.tenantId, item.conversationId) as { epoch: number } | undefined;

      if (!conv || conv.epoch !== item.expectedEpoch) {
        db.prepare(
          `UPDATE outbox
           SET state = 'CANCELLED', error_code = 'STALE_EPOCH', lease_owner = NULL, lease_until = NULL, updated_at = ?
           WHERE id = ?`
        ).run(now, item.id);
        return { state: 'CANCELLED', providerMessageId: null };
      }

      if (options.simulateAmbiguousTimeout) {
        db.prepare(
          `UPDATE outbox
           SET state = 'UNKNOWN', error_code = 'SIMULATED_AMBIGUOUS_TIMEOUT', lease_owner = NULL, lease_until = NULL, updated_at = ?
           WHERE id = ?`
        ).run(now, item.id);
        return { state: 'UNKNOWN', providerMessageId: null };
      }

      const providerMessageId = `sim_out_${randomUUID()}`;
      db.prepare(
        `UPDATE outbox
         SET state = 'ACCEPTED', provider_message_id = ?, lease_owner = NULL, lease_until = NULL, updated_at = ?
         WHERE id = ?`
      ).run(providerMessageId, now, item.id);

      db.prepare(
        `UPDATE messages SET provider_message_id = ? WHERE tenant_id = ? AND id = ?`
      ).run(providerMessageId, item.tenantId, item.messageId);

      return { state: 'ACCEPTED', providerMessageId };
    });
  }
}
