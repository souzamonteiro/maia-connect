import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  initialConversationState,
  NotFoundError,
  type OutboundDispatchRequest,
  type OutboundDispatchResult
} from '@maia/domain';
import type { SqliteDatabase } from './database.js';
import { ChannelRepository, ContactRepository, InboxOutboxRepository, type InboxItem } from './repositories.js';

interface SendTarget {
  body: string;
  account: string;
  sender: string;
  recipient: string;
  inboundSid: string | null;
}

export class TwilioRepository {
  private readonly channels: ChannelRepository;
  private readonly contacts: ContactRepository;
  private readonly inbox: InboxOutboxRepository;

  constructor(private readonly sqlite: SqliteDatabase) {
    this.channels = new ChannelRepository(sqlite);
    this.contacts = new ContactRepository(sqlite);
    this.inbox = new InboxOutboxRepository(sqlite);
  }

  receive(account: string, sender: string, sid: string, from: string, body: string, unsupported: boolean) {
    return this.sqlite.withImmediateTransaction((db) => {
      const channel = this.channels.findActiveWhatsAppRoute(account, sender, db, 'twilio');
      if (!channel) throw new NotFoundError('Twilio route unavailable', 'TWILIO_ROUTE_UNAVAILABLE');
      return this.inbox.enqueueInbox({
        tenantId: channel.tenantId,
        provider: 'twilio',
        account,
        eventKey: sid,
        payload: unsupported ? { channelId: channel.id } : { channelId: channel.id, from, body },
        ...(unsupported ? { quarantineCode: 'UNSUPPORTED_TWILIO_MESSAGE' } : {})
      }, db);
    });
  }

  process(item: InboxItem, worker: string): { processed: boolean; conversationId?: string } {
    return this.sqlite.withImmediateTransaction((db) => {
      const pending = db.prepare(
        `SELECT created_at FROM inbox WHERE id = ? AND tenant_id = ? AND provider = 'twilio'
         AND state = 'PROCESSING' AND lease_owner = ? AND attempts = ?`
      ).get(item.id, item.tenantId, worker, item.attempts) as { created_at: string } | undefined;
      if (!pending) return { processed: false };

      const { channelId, from, body } = JSON.parse(item.payloadJson) as {
        channelId: string; from: string; body: string;
      };
      const route = db.prepare(
        `SELECT tenants.automation_enabled FROM channels JOIN tenants ON tenants.id = channels.tenant_id
         WHERE channels.tenant_id = ? AND channels.id = ? AND channels.transport = 'twilio'
           AND channels.external_account = ? AND channels.active = 1 AND tenants.status = 'active'`
      ).get(item.tenantId, channelId, item.account) as { automation_enabled: number } | undefined;
      if (!route) {
        this.inbox.markInboxFailed(item.id, 'TWILIO_ROUTE_UNAVAILABLE', true);
        return { processed: false };
      }

      const scope = `twilio:${channelId}`;
      const { contact } = this.contacts.findOrCreateByIdentity({
        tenantId: item.tenantId, provider: 'whatsapp', scope, type: 'phone_e164', value: from, verified: true
      }, db);
      const current = db.prepare(
        `SELECT id, seq FROM conversations
         WHERE tenant_id = ? AND channel_id = ? AND contact_id = ? AND state <> 'CLOSED'
         ORDER BY created_at DESC, id DESC LIMIT 1`
      ).get(item.tenantId, channelId, contact.id) as { id: string; seq: number } | undefined;
      const id = current?.id ?? randomUUID();
      const seq = (current?.seq ?? 0) + 1;
      const now = new Date().toISOString();
      if (current) {
        db.prepare(
          `UPDATE conversations SET seq = ?, updated_at = ?, last_customer_at = MAX(COALESCE(last_customer_at, ?), ?)
           WHERE tenant_id = ? AND id = ?`
        ).run(seq, now, pending.created_at, pending.created_at, item.tenantId, id);
      } else {
        const initialState = initialConversationState(Boolean(route.automation_enabled));
        db.prepare(
          `INSERT INTO conversations (id, tenant_id, channel_id, contact_id, state, seq, created_at, updated_at, last_customer_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`
        ).run(id, item.tenantId, channelId, contact.id, initialState, now, now, pending.created_at);
      }
      db.prepare(
        `INSERT INTO messages (id, tenant_id, conversation_id, seq, direction, actor, body, provider_message_id, created_at)
         VALUES (?, ?, ?, ?, 'inbound', 'customer', ?, ?, ?)`
      ).run(randomUUID(), item.tenantId, id, seq, body, item.eventKey, pending.created_at);
      this.inbox.markInboxProcessed(item.id, db);
      return { processed: true, conversationId: id };
    });
  }

  sendTarget(request: OutboundDispatchRequest, db: DatabaseSync = this.sqlite.db): SendTarget | undefined {
    if (!request.leaseOwner) return undefined;
    return db.prepare(
      `SELECT m.body, ch.external_account AS account, ch.external_number AS sender, ci.value AS recipient,
          (SELECT provider_message_id FROM messages AS inbound WHERE inbound.tenant_id = c.tenant_id
           AND inbound.conversation_id = c.id AND inbound.direction = 'inbound' ORDER BY inbound.seq DESC LIMIT 1) AS inboundSid
       FROM outbox AS o
       JOIN conversations AS c ON c.tenant_id = o.tenant_id AND c.id = o.conversation_id
       JOIN channels AS ch ON ch.tenant_id = c.tenant_id AND ch.id = c.channel_id
       JOIN tenants AS t ON t.id = ch.tenant_id
       JOIN messages AS m ON m.tenant_id = o.tenant_id AND m.id = o.message_id AND m.conversation_id = c.id
       JOIN contact_identities AS ci ON ci.tenant_id = c.tenant_id AND ci.contact_id = c.contact_id
         AND ci.scope = 'twilio:' || ch.id AND ci.provider = 'whatsapp' AND ci.type = 'phone_e164' AND ci.verified = 1
       WHERE o.tenant_id = ? AND o.id = ? AND o.provider = 'twilio' AND o.state = 'SENDING'
         AND o.lease_owner = ? AND o.lease_until > ? AND o.expected_epoch = c.epoch
         AND ch.transport = 'twilio' AND ch.active = 1 AND t.status = 'active'
         AND ((m.actor = 'human' AND c.state = 'HUMAN')
           OR (m.actor = 'bot' AND c.state IN ('BOT', 'QUEUED')))`
    ).get(request.tenantId, request.outboxId, request.leaseOwner, new Date().toISOString()) as SendTarget | undefined;
  }

  finish(request: OutboundDispatchRequest, result: OutboundDispatchResult): void {
    const leaseOwner = request.leaseOwner;
    if (!leaseOwner) return;
    this.sqlite.withImmediateTransaction((db) => {
      const updated = db.prepare(
        `UPDATE outbox SET state = ?, error_code = ?, provider_message_id = ?, lease_owner = NULL, lease_until = NULL,
             updated_at = ?, delivery_status = COALESCE(delivery_status, ?)
         WHERE tenant_id = ? AND id = ? AND provider = 'twilio' AND state = 'SENDING' AND lease_owner = ?
         RETURNING message_id`
      ).get(result.state, result.errorCode ?? null, result.providerMessageId, new Date().toISOString(),
        result.state === 'ACCEPTED' ? 'queued' : null, request.tenantId, request.outboxId, leaseOwner) as
        { message_id: string } | undefined;
      if (updated && result.providerMessageId) {
        db.prepare('UPDATE messages SET provider_message_id = ? WHERE tenant_id = ? AND id = ?')
          .run(result.providerMessageId, request.tenantId, updated.message_id);
      }
    });
  }

  delivery(account: string, sender: string, recipient: string, outboxId: string, sid: string, status: string): void {
    this.sqlite.withImmediateTransaction((db) => {
      const channel = this.channels.findActiveWhatsAppRoute(account, sender, db, 'twilio');
      if (!channel) throw new NotFoundError('Twilio route unavailable', 'TWILIO_ROUTE_UNAVAILABLE');
      const rank = ['queued', 'sent', 'delivered', 'read'].indexOf(status);
      const failed = status === 'failed' || status === 'undelivered';
      if (rank < 0 && !failed) return;
      const updated = db.prepare(
        `UPDATE outbox SET state = 'ACCEPTED', provider_message_id = ?, lease_owner = NULL, lease_until = NULL,
          error_code = NULL, updated_at = ?,
          delivery_status = CASE
            WHEN ? > CASE delivery_status WHEN 'queued' THEN 0 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE -1 END
            THEN ? ELSE delivery_status END,
          delivery_failed = MAX(delivery_failed, ?)
         WHERE id = ? AND tenant_id = ? AND provider = 'twilio' AND state IN ('SENDING', 'UNKNOWN', 'ACCEPTED')
           AND (provider_message_id IS NULL OR provider_message_id = ?)
           AND EXISTS (SELECT 1 FROM conversations AS c JOIN contact_identities AS ci
             ON ci.tenant_id = c.tenant_id AND ci.contact_id = c.contact_id
             WHERE c.id = outbox.conversation_id AND c.tenant_id = outbox.tenant_id AND c.channel_id = ?
               AND ci.scope = 'twilio:' || c.channel_id AND ci.provider = 'whatsapp'
               AND ci.type = 'phone_e164' AND ci.value = ?)
         RETURNING message_id`
      ).get(sid, new Date().toISOString(), rank, status, Number(failed), outboxId, channel.tenantId,
        sid, channel.id, recipient) as { message_id: string } | undefined;
      if (updated) {
        db.prepare('UPDATE messages SET provider_message_id = ? WHERE tenant_id = ? AND id = ?')
          .run(sid, channel.tenantId, updated.message_id);
      }
    });
  }
}
