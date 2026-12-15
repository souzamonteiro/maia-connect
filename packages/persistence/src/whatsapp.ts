import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  initialConversationState,
  type OutboundDispatchRequest,
  type OutboundDispatchResult
} from '@maia/domain';
import type { SqliteDatabase } from './database.js';
import { ContactRepository, InboxOutboxRepository, type InboxItem } from './repositories.js';

export interface WhatsAppSendTarget {
  body: string;
  templateName: string | null;
  templateLanguage: string | null;
  account: string;
  phoneNumberId: string;
  recipient: string;
  lastCustomerAt: string | null;
  attempts: number;
}

export type WhatsAppInboxProcessResult =
  | { kind: 'skipped' }
  | { kind: 'message'; conversationId: string; messageId: string; seq: number }
  | { kind: 'status'; matched: boolean };

interface WhatsAppTextInboxPayload {
  kind: 'text';
  channelId: string;
  id: string;
  from: string;
  timestamp: string;
  body: string;
  contactName?: string;
}

interface WhatsAppStatusInboxPayload {
  kind: 'status';
  channelId: string;
  id: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  timestamp: string;
  errorCode?: string;
}

function normalizePhoneE164(rawDigits: string): string {
  const cleaned = rawDigits.startsWith('+') ? rawDigits : `+${rawDigits}`;
  return cleaned;
}

function unixSecondsToIso(rawSeconds: string, fallbackIso: string): string {
  if (!/^\d{1,12}$/.test(rawSeconds)) return fallbackIso;
  const ms = Number(rawSeconds) * 1000;
  if (!Number.isFinite(ms) || ms <= 0) return fallbackIso;
  return new Date(ms).toISOString();
}

export class WhatsAppRepository {
  private readonly contacts: ContactRepository;
  private readonly inbox: InboxOutboxRepository;

  constructor(private readonly sqlite: SqliteDatabase) {
    this.contacts = new ContactRepository(sqlite);
    this.inbox = new InboxOutboxRepository(sqlite);
  }

  /**
   * Processes a claimed Meta WhatsApp Cloud API inbox item (inbound text or status callback).
   * Enforces active route ownership, tenant isolation, monotonic status progression (T07),
   * and UTC customer service window tracking (T08).
   */
  processInboxItem(item: InboxItem, workerId: string): WhatsAppInboxProcessResult {
    return this.sqlite.withImmediateTransaction((db) => {
      const pending = db
        .prepare(
          `SELECT created_at FROM inbox
           WHERE id = ? AND tenant_id = ? AND provider = 'whatsapp'
             AND state = 'PROCESSING' AND lease_owner = ? AND attempts = ?`
        )
        .get(item.id, item.tenantId, workerId, item.attempts) as { created_at: string } | undefined;
      if (!pending) return { kind: 'skipped' };

      const parsed = JSON.parse(item.payloadJson) as
        | WhatsAppTextInboxPayload
        | WhatsAppStatusInboxPayload
        | { kind?: string; channelId?: string };

      if (!parsed.channelId) {
        this.inbox.markInboxFailed(item.id, 'WHATSAPP_MISSING_CHANNEL', true);
        return { kind: 'skipped' };
      }

      const route = db
        .prepare(
          `SELECT channels.id, tenants.automation_enabled
           FROM channels
           JOIN tenants ON tenants.id = channels.tenant_id
           WHERE channels.tenant_id = ? AND channels.id = ?
             AND channels.provider = 'whatsapp' AND channels.transport IS NULL
             AND channels.external_account = ? AND channels.active = 1
             AND tenants.status = 'active'`
        )
        .get(item.tenantId, parsed.channelId, item.account) as
        | { id: string; automation_enabled: number }
        | undefined;
      if (!route) {
        this.inbox.markInboxFailed(item.id, 'WHATSAPP_ROUTE_UNAVAILABLE', true);
        return { kind: 'skipped' };
      }

      if (parsed.kind === 'text') {
        const textPayload = parsed as WhatsAppTextInboxPayload;
        const now = new Date().toISOString();
        const eventIso = unixSecondsToIso(textPayload.timestamp, pending.created_at);
        const scope = `whatsapp:${textPayload.channelId}`;
        const phoneE164 = normalizePhoneE164(textPayload.from);

        const { contact } = this.contacts.findOrCreateByIdentity(
          {
            tenantId: item.tenantId,
            provider: 'whatsapp',
            scope,
            type: 'phone_e164',
            value: phoneE164,
            displayName: textPayload.contactName ?? null,
            verified: true
          },
          db
        );

        const current = db
          .prepare(
            `SELECT id, seq FROM conversations
             WHERE tenant_id = ? AND channel_id = ? AND contact_id = ? AND state <> 'CLOSED'
             ORDER BY created_at DESC, id DESC LIMIT 1`
          )
          .get(item.tenantId, textPayload.channelId, contact.id) as
          | { id: string; seq: number }
          | undefined;

        const conversationId = current?.id ?? randomUUID();
        const seq = (current?.seq ?? 0) + 1;

        if (current) {
          db.prepare(
            `UPDATE conversations
             SET seq = ?, updated_at = ?, last_customer_at = MAX(COALESCE(last_customer_at, ?), ?)
             WHERE tenant_id = ? AND id = ?`
          ).run(seq, now, eventIso, eventIso, item.tenantId, conversationId);
        } else {
          const initialState = initialConversationState(Boolean(route.automation_enabled));
          db.prepare(
            `INSERT INTO conversations (
              id, tenant_id, channel_id, contact_id, state, epoch, seq,
              assigned_user_id, department, last_customer_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, 1, 1, NULL, NULL, ?, ?, ?)`
          ).run(
            conversationId,
            item.tenantId,
            textPayload.channelId,
            contact.id,
            initialState,
            eventIso,
            now,
            now
          );
        }

        const messageId = randomUUID();
        db.prepare(
          `INSERT INTO messages (
            id, tenant_id, conversation_id, seq, direction, actor, body,
            provider_message_id, client_request_id, created_at
          ) VALUES (?, ?, ?, ?, 'inbound', 'customer', ?, ?, NULL, ?)`
        ).run(messageId, item.tenantId, conversationId, seq, textPayload.body, textPayload.id, eventIso);

        this.inbox.markInboxProcessed(item.id, db);
        return { kind: 'message', conversationId, messageId, seq };
      }

      if (parsed.kind === 'status') {
        const statusPayload = parsed as WhatsAppStatusInboxPayload;
        const matched = this.applyStatus(
          item.tenantId,
          statusPayload.channelId,
          statusPayload.id,
          statusPayload.status,
          unixSecondsToIso(statusPayload.timestamp, pending.created_at),
          statusPayload.errorCode ?? null,
          db
        );
        this.inbox.markInboxProcessed(item.id, db);
        return { kind: 'status', matched };
      }

      this.inbox.markInboxFailed(item.id, 'UNSUPPORTED_WHATSAPP_EVENT', true);
      return { kind: 'skipped' };
    });
  }

  /**
   * Monotonic delivery status progression (sent -> delivered -> read) without regression (T07).
   * Failure is stored as separate evidence (delivery_failed + delivery_error_code).
   */
  applyStatus(
    tenantId: string,
    channelId: string,
    providerMessageId: string,
    status: 'sent' | 'delivered' | 'read' | 'failed',
    statusIso: string,
    errorCode: string | null,
    db: DatabaseSync = this.sqlite.db
  ): boolean {
    const rank = ['queued', 'sent', 'delivered', 'read'].indexOf(status);
    const failed = status === 'failed';
    if (rank < 0 && !failed) return false;

    const now = new Date().toISOString();
    const res = db
      .prepare(
        `UPDATE outbox
         SET state = CASE WHEN state IN ('SENDING', 'UNKNOWN') THEN 'ACCEPTED' ELSE state END,
             lease_owner = NULL,
             lease_until = NULL,
             updated_at = ?,
             last_status_at = MAX(COALESCE(last_status_at, ?), ?),
             delivery_status = CASE
               WHEN ? > CASE delivery_status
                 WHEN 'queued' THEN 0
                 WHEN 'sent' THEN 1
                 WHEN 'delivered' THEN 2
                 WHEN 'read' THEN 3
                 ELSE -1 END
               THEN ? ELSE delivery_status END,
             delivery_failed = MAX(delivery_failed, ?),
             delivery_error_code = CASE
               WHEN ? = 1 THEN COALESCE(?, delivery_error_code, 'DELIVERY_FAILED')
               ELSE delivery_error_code END
         WHERE tenant_id = ? AND provider = 'whatsapp' AND provider_message_id = ?
           AND state IN ('SENDING', 'UNKNOWN', 'ACCEPTED')
           AND EXISTS (
             SELECT 1 FROM conversations AS c
             WHERE c.tenant_id = outbox.tenant_id AND c.id = outbox.conversation_id
               AND c.channel_id = ?
           )`
      )
      .run(
        now,
        statusIso,
        statusIso,
        rank,
        failed ? null : status,
        Number(failed),
        Number(failed),
        errorCode,
        tenantId,
        providerMessageId,
        channelId
      );

    return res.changes > 0;
  }

  /**
   * Resolves outbound WhatsApp dispatch target while enforcing lease ownership,
   * conversation epoch fencing, active channel/tenant, and actor authority.
   */
  getSendTarget(
    request: OutboundDispatchRequest,
    db: DatabaseSync = this.sqlite.db
  ): WhatsAppSendTarget | undefined {
    if (!request.leaseOwner) return undefined;
    const row = db
      .prepare(
        `SELECT m.body, m.template_name, m.template_language,
                ch.external_account AS account, ch.external_number AS phone_number_id,
                ci.value AS recipient, c.last_customer_at, o.attempts
         FROM outbox AS o
         JOIN conversations AS c ON c.tenant_id = o.tenant_id AND c.id = o.conversation_id
         JOIN channels AS ch ON ch.tenant_id = c.tenant_id AND ch.id = c.channel_id
         JOIN tenants AS t ON t.id = ch.tenant_id
         JOIN messages AS m ON m.tenant_id = o.tenant_id AND m.id = o.message_id AND m.conversation_id = c.id
         JOIN contact_identities AS ci ON ci.tenant_id = c.tenant_id AND ci.contact_id = c.contact_id
           AND ci.scope = 'whatsapp:' || ch.id AND ci.provider = 'whatsapp'
           AND ci.type = 'phone_e164' AND ci.verified = 1
         WHERE o.tenant_id = ? AND o.id = ? AND o.provider = 'whatsapp' AND o.state = 'SENDING'
           AND o.lease_owner = ? AND o.lease_until > ? AND o.expected_epoch = c.epoch
           AND ch.provider = 'whatsapp' AND ch.transport IS NULL AND ch.active = 1
           AND t.status = 'active'
           AND ((m.actor = 'human' AND c.state = 'HUMAN')
             OR (m.actor = 'bot' AND c.state IN ('BOT', 'QUEUED')))`
      )
      .get(request.tenantId, request.outboxId, request.leaseOwner, new Date().toISOString()) as
      | {
          body: string;
          template_name: string | null;
          template_language: string | null;
          account: string;
          phone_number_id: string;
          recipient: string;
          last_customer_at: string | null;
          attempts: number;
        }
      | undefined;

    if (!row) return undefined;
    return {
      body: row.body,
      templateName: row.template_name,
      templateLanguage: row.template_language,
      account: row.account,
      phoneNumberId: row.phone_number_id,
      recipient: row.recipient,
      lastCustomerAt: row.last_customer_at,
      attempts: Number(row.attempts)
    };
  }

  finishSend(request: OutboundDispatchRequest, result: OutboundDispatchResult): void {
    const leaseOwner = request.leaseOwner;
    if (!leaseOwner) return;
    this.sqlite.withImmediateTransaction((db) => {
      const updated = db
        .prepare(
          `UPDATE outbox
           SET state = ?, error_code = ?, provider_message_id = ?,
               lease_owner = NULL, lease_until = NULL, updated_at = ?,
               delivery_status = COALESCE(delivery_status, ?)
           WHERE tenant_id = ? AND id = ? AND provider = 'whatsapp'
             AND state = 'SENDING' AND lease_owner = ?
           RETURNING message_id`
        )
        .get(
          result.state,
          result.errorCode ?? null,
          result.providerMessageId,
          new Date().toISOString(),
          result.state === 'ACCEPTED' ? 'queued' : null,
          request.tenantId,
          request.outboxId,
          leaseOwner
        ) as { message_id: string } | undefined;

      if (updated && result.providerMessageId) {
        db.prepare(`UPDATE messages SET provider_message_id = ? WHERE tenant_id = ? AND id = ?`).run(
          result.providerMessageId,
          request.tenantId,
          updated.message_id
        );
      }
    });
  }

  /**
   * Requeues an unaccepted transient send (e.g. HTTP 429 Retry-After or 503) back to PENDING.
   * Never used for ambiguous timeouts (those stay UNKNOWN).
   */
  scheduleRetry(request: OutboundDispatchRequest, delayMs: number, errorCode: string): void {
    const leaseOwner = request.leaseOwner;
    if (!leaseOwner) return;
    const now = Date.now();
    const nextAttemptIso = new Date(now + Math.max(0, delayMs)).toISOString();
    const nowIso = new Date(now).toISOString();
    this.sqlite.withImmediateTransaction((db) => {
      db.prepare(
        `UPDATE outbox
         SET state = 'PENDING', error_code = ?, next_attempt_at = ?,
             lease_owner = NULL, lease_until = NULL, updated_at = ?
         WHERE tenant_id = ? AND id = ? AND provider = 'whatsapp'
           AND state = 'SENDING' AND lease_owner = ?`
      ).run(errorCode, nextAttemptIso, nowIso, request.tenantId, request.outboxId, leaseOwner);
    });
  }
}
