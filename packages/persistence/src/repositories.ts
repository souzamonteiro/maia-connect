import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  assertExpectedEpoch,
  assertValidTransition,
  ConflictError,
  NotFoundError,
  ValidationError,
  type Channel,
  type Contact,
  type ContactIdentity,
  type Conversation,
  type ConversationState,
  type IdentityType,
  type InboxState,
  type Message,
  type OutboxState,
  type Provider,
  type Tenant,
  type TransportProvider,
  type WorkflowDefinition,
  type WorkflowFieldDefinition,
  type WorkflowInstance,
  type WorkflowStageDefinition
} from '@maia/domain';
import type { SqliteDatabase } from './database.js';

export interface AuditRecordInput {
  tenantId: string;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  result: 'allow' | 'deny' | 'success' | 'error';
  correlationId: string;
  metadata?: Record<string, unknown>;
}

export interface AuditRecord {
  id: string;
  tenantId: string;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  result: string;
  correlationId: string;
  metadataJson: string;
  createdAt: string;
}

export class AuditRepository {
  constructor(private readonly sqlite: SqliteDatabase) {}

  append(input: AuditRecordInput, db: DatabaseSync = this.sqlite.db): AuditRecord {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const metadataJson = JSON.stringify(input.metadata ?? {});
    db.prepare(
      `INSERT INTO audit_logs (
        id, tenant_id, actor_user_id, action, resource_type, resource_id,
        result, correlation_id, metadata_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.tenantId,
      input.actorUserId,
      input.action,
      input.resourceType,
      input.resourceId,
      input.result,
      input.correlationId,
      metadataJson,
      createdAt
    );

    return {
      id,
      tenantId: input.tenantId,
      actorUserId: input.actorUserId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      result: input.result,
      correlationId: input.correlationId,
      metadataJson,
      createdAt
    };
  }

  listByTenant(tenantId: string, limit = 50): AuditRecord[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT id, tenant_id, actor_user_id, action, resource_type, resource_id,
                result, correlation_id, metadata_json, created_at
         FROM audit_logs
         WHERE tenant_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`
      )
      .all(tenantId, Math.min(Math.max(limit, 1), 200)) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      tenantId: String(r.tenant_id),
      actorUserId: r.actor_user_id === null ? null : String(r.actor_user_id),
      action: String(r.action),
      resourceType: String(r.resource_type),
      resourceId: r.resource_id === null ? null : String(r.resource_id),
      result: String(r.result),
      correlationId: String(r.correlation_id),
      metadataJson: String(r.metadata_json),
      createdAt: String(r.created_at)
    }));
  }
}

export class TenantRepository {
  constructor(private readonly sqlite: SqliteDatabase) {}

  create(params: { slug: string; name: string; automationEnabled?: boolean }): Tenant {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const automation = params.automationEnabled ? 1 : 0;
    try {
      this.sqlite.db
        .prepare(
          `INSERT INTO tenants (id, slug, name, status, automation_enabled, created_at)
           VALUES (?, ?, ?, 'active', ?, ?)`
        )
        .run(id, params.slug, params.name, automation, createdAt);
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
        throw new ConflictError(`Tenant slug "${params.slug}" already exists`, 'TENANT_EXISTS');
      }
      throw err;
    }
    return {
      id,
      slug: params.slug,
      name: params.name,
      status: 'active',
      automationEnabled: Boolean(automation),
      createdAt
    };
  }

  getById(tenantId: string): Tenant | null {
    const row = this.sqlite.db
      .prepare(
        `SELECT id, slug, name, status, automation_enabled, created_at
         FROM tenants WHERE id = ?`
      )
      .get(tenantId) as Record<string, unknown> | undefined;
    return row ? mapTenant(row) : null;
  }

  getBySlug(slug: string): Tenant | null {
    const row = this.sqlite.db
      .prepare(
        `SELECT id, slug, name, status, automation_enabled, created_at
         FROM tenants WHERE slug = ?`
      )
      .get(slug) as Record<string, unknown> | undefined;
    return row ? mapTenant(row) : null;
  }
}

export class ChannelRepository {
  constructor(private readonly sqlite: SqliteDatabase) {}

  create(params: {
    tenantId: string;
    provider: Provider;
    externalAccount: string;
    externalNumber: string;
    secretRef?: string | null;
    transport?: 'twilio';
  }): Channel {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    try {
      this.sqlite.db
        .prepare(
          `INSERT INTO channels (
            id, tenant_id, provider, external_account, external_number, secret_ref, active, created_at, transport
          ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
        )
        .run(
          id,
          params.tenantId,
          params.provider,
          params.externalAccount,
          params.externalNumber,
          params.secretRef ?? null,
          createdAt,
          params.transport ?? null
        );
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
        throw new ConflictError('Channel route already registered', 'CHANNEL_ROUTE_EXISTS');
      }
      throw err;
    }
    return {
      id,
      tenantId: params.tenantId,
      provider: params.provider,
      externalAccount: params.externalAccount,
      externalNumber: params.externalNumber,
      secretRef: params.secretRef ?? null,
      active: true,
      createdAt
    };
  }

  findByTenantAndNumber(
    tenantId: string,
    provider: Provider,
    externalNumber: string
  ): Channel | null {
    const row = this.sqlite.db
      .prepare(
        `SELECT id, tenant_id, provider, external_account, external_number, secret_ref, active, created_at
         FROM channels
         WHERE tenant_id = ? AND provider = ? AND external_number = ? AND active = 1`
      )
      .get(tenantId, provider, externalNumber) as Record<string, unknown> | undefined;
    return row ? mapChannel(row) : null;
  }

  findActiveWhatsAppRoute(account: string, number: string, db: DatabaseSync, transport?: 'twilio'): Channel | null {
    const row = db.prepare(
      `SELECT channels.* FROM channels
       JOIN tenants ON tenants.id = channels.tenant_id
       WHERE channels.provider = 'whatsapp' AND channels.external_account = ?
         AND channels.external_number = ? AND channels.transport IS ? AND channels.active = 1 AND tenants.status = 'active'`
    ).get(account, number, transport ?? null) as Record<string, unknown> | undefined;
    return row ? mapChannel(row) : null;
  }

  listByTenant(tenantId: string): Channel[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT id, tenant_id, provider, external_account, external_number, secret_ref, active, created_at
         FROM channels WHERE tenant_id = ? ORDER BY created_at ASC`
      )
      .all(tenantId) as Array<Record<string, unknown>>;
    return rows.map(mapChannel);
  }
}

export class ContactRepository {
  constructor(private readonly sqlite: SqliteDatabase) {}

  /**
   * Resolves or creates a contact by scoped external identity.
   * Never merges contacts by display name alone (docs/03-WHATSAPP.md).
   */
  findOrCreateByIdentity(
    params: {
      tenantId: string;
      provider: Provider;
      scope: string;
      type: IdentityType;
      value: string;
      displayName?: string | null;
      verified?: boolean;
    },
    db?: DatabaseSync
  ): { contact: Contact; identity: ContactIdentity; created: boolean } {
    const run = (conn: DatabaseSync) => {
      const existing = conn
        .prepare(
          `SELECT ci.id AS identity_id, ci.tenant_id, ci.contact_id, ci.provider, ci.scope,
                  ci.type, ci.value, ci.verified, ci.created_at AS identity_created_at,
                  c.display_name, c.created_at AS contact_created_at
           FROM contact_identities ci
           JOIN contacts c ON c.tenant_id = ci.tenant_id AND c.id = ci.contact_id
           WHERE ci.tenant_id = ? AND ci.provider = ? AND ci.scope = ? AND ci.type = ? AND ci.value = ?`
        )
        .get(
          params.tenantId,
          params.provider,
          params.scope,
          params.type,
          params.value
        ) as Record<string, unknown> | undefined;

      if (existing) {
        return {
          contact: {
            id: String(existing.contact_id),
            tenantId: String(existing.tenant_id),
            displayName: existing.display_name === null ? null : String(existing.display_name),
            createdAt: String(existing.contact_created_at)
          },
          identity: {
            id: String(existing.identity_id),
            tenantId: String(existing.tenant_id),
            contactId: String(existing.contact_id),
            provider: existing.provider as Provider,
            scope: String(existing.scope),
            type: existing.type as IdentityType,
            value: String(existing.value),
            verified: Boolean(existing.verified),
            createdAt: String(existing.identity_created_at)
          },
          created: false
        };
      }

      const now = new Date().toISOString();
      const contactId = randomUUID();
      const identityId = randomUUID();
      conn
        .prepare(
          `INSERT INTO contacts (id, tenant_id, display_name, created_at)
           VALUES (?, ?, ?, ?)`
        )
        .run(contactId, params.tenantId, params.displayName ?? null, now);

      conn
        .prepare(
          `INSERT INTO contact_identities (
            id, tenant_id, contact_id, provider, scope, type, value, verified, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          identityId,
          params.tenantId,
          contactId,
          params.provider,
          params.scope,
          params.type,
          params.value,
          params.verified ? 1 : 0,
          now
        );

      return {
        contact: {
          id: contactId,
          tenantId: params.tenantId,
          displayName: params.displayName ?? null,
          createdAt: now
        },
        identity: {
          id: identityId,
          tenantId: params.tenantId,
          contactId,
          provider: params.provider,
          scope: params.scope,
          type: params.type,
          value: params.value,
          verified: Boolean(params.verified),
          createdAt: now
        },
        created: true
      };
    };

    return db ? run(db) : this.sqlite.withImmediateTransaction(run);
  }

  getById(tenantId: string, contactId: string): Contact | null {
    const row = this.sqlite.db
      .prepare(`SELECT id, tenant_id, display_name, created_at FROM contacts WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, contactId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      id: String(row.id),
      tenantId: String(row.tenant_id),
      displayName: row.display_name === null ? null : String(row.display_name),
      createdAt: String(row.created_at)
    };
  }
}

export class ConversationRepository {
  constructor(private readonly sqlite: SqliteDatabase) {}

  listByTenant(tenantId: string, state?: ConversationState, limit = 50): Conversation[] {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    const rows = state
      ? (this.sqlite.db
          .prepare(
            `SELECT * FROM conversations
             WHERE tenant_id = ? AND state = ?
             ORDER BY updated_at DESC, id DESC LIMIT ?`
          )
          .all(tenantId, state, safeLimit) as Array<Record<string, unknown>>)
      : (this.sqlite.db
          .prepare(
            `SELECT * FROM conversations
             WHERE tenant_id = ?
             ORDER BY updated_at DESC, id DESC LIMIT ?`
          )
          .all(tenantId, safeLimit) as Array<Record<string, unknown>>);

    return rows.map(mapConversation);
  }

  getById(tenantId: string, conversationId: string): Conversation {
    const row = this.sqlite.db
      .prepare(`SELECT * FROM conversations WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, conversationId) as Record<string, unknown> | undefined;
    if (!row) {
      throw new NotFoundError('Conversation not found', 'CONVERSATION_NOT_FOUND');
    }
    return mapConversation(row);
  }

  listMessages(tenantId: string, conversationId: string, afterSeq = 0, limit = 100): Message[] {
    // Verify conversation belongs to tenant first
    this.getById(tenantId, conversationId);
    const rows = this.sqlite.db
      .prepare(
        `SELECT m.*, o.state AS send_state, o.delivery_status, o.delivery_failed,
                COALESCE(o.delivery_error_code, o.error_code) AS send_error_code
         FROM messages AS m LEFT JOIN outbox AS o ON o.tenant_id = m.tenant_id AND o.message_id = m.id
           AND o.provider IN ('twilio', 'whatsapp')
         WHERE m.tenant_id = ? AND m.conversation_id = ? AND m.seq > ?
         ORDER BY m.seq ASC LIMIT ?`
      )
      .all(tenantId, conversationId, afterSeq, Math.min(Math.max(limit, 1), 200)) as Array<
      Record<string, unknown>
    >;
    return rows.map(mapMessage);
  }

  /** Transitions conversation state and increments epoch inside a serialized transaction. */
  transitionState(params: {
    tenantId: string;
    conversationId: string;
    expectedEpoch: number;
    toState: ConversationState;
    assignedUserId?: string | null;
    actorUserId?: string;
  }, db?: DatabaseSync): Conversation {
    const run = (db: DatabaseSync): Conversation => {
      const row = db
        .prepare(`SELECT * FROM conversations WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.conversationId) as Record<string, unknown> | undefined;
      if (!row) {
        throw new NotFoundError('Conversation not found', 'CONVERSATION_NOT_FOUND');
      }
      const current = mapConversation(row);
      assertExpectedEpoch(current.epoch, params.expectedEpoch);
      if (params.actorUserId && current.state === 'HUMAN' && current.assignedUserId !== params.actorUserId) {
        throw new ConflictError('Conversation is assigned to another operator', 'NOT_ASSIGNED_OPERATOR');
      }
      assertValidTransition(current.state, params.toState);

      const now = new Date().toISOString();
      const nextEpoch = current.epoch + 1;
      const nextAssigned =
        params.toState === 'HUMAN'
          ? (params.assignedUserId ?? current.assignedUserId)
          : null;

      if (current.state === 'HUMAN' && params.toState !== 'HUMAN') {
        db.prepare(
          `UPDATE assignments SET ended_at = ?
           WHERE tenant_id = ? AND conversation_id = ? AND ended_at IS NULL`
        ).run(now, params.tenantId, params.conversationId);
      }

      if (params.toState === 'HUMAN') {
        if (!nextAssigned) {
          throw new ValidationError('assignedUserId is required to claim conversation');
        }
        db.prepare(
          `UPDATE assignments SET ended_at = ?
           WHERE tenant_id = ? AND conversation_id = ? AND ended_at IS NULL`
        ).run(now, params.tenantId, params.conversationId);
        db.prepare(
          `INSERT INTO assignments (id, tenant_id, conversation_id, user_id, started_at, ended_at)
           VALUES (?, ?, ?, ?, ?, NULL)`
        ).run(randomUUID(), params.tenantId, params.conversationId, nextAssigned, now);
      }

      db.prepare(
        `UPDATE conversations
         SET state = ?, epoch = ?, assigned_user_id = ?, updated_at = ?
         WHERE tenant_id = ? AND id = ?`
      ).run(
        params.toState,
        nextEpoch,
        nextAssigned,
        now,
        params.tenantId,
        params.conversationId
      );

      return {
        ...current,
        state: params.toState,
        epoch: nextEpoch,
        assignedUserId: nextAssigned,
        updatedAt: now
      };
    };
    return db ? run(db) : this.sqlite.withImmediateTransaction(run);
  }

  /**
   * Appends a manual message from an authorized human operator and enqueues outbox atomically.
   * Uses client_request_id for idempotency.
   */
  sendManualMessage(params: {
    tenantId: string;
    conversationId: string;
    userId: string;
    body: string;
    clientRequestId: string;
    templateName?: string | null;
    templateLanguage?: string | null;
  }): { message: Message; deduplicated: boolean } {
    return this.sqlite.withImmediateTransaction((db) => {
      const existingMsg = db
        .prepare(
          `SELECT * FROM messages
           WHERE tenant_id = ? AND conversation_id = ? AND client_request_id = ?`
        )
        .get(params.tenantId, params.conversationId, params.clientRequestId) as
        | Record<string, unknown>
        | undefined;

      const convRow = db
        .prepare(`SELECT * FROM conversations WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.conversationId) as Record<string, unknown> | undefined;
      if (!convRow) {
        throw new NotFoundError('Conversation not found', 'CONVERSATION_NOT_FOUND');
      }
      const conv = mapConversation(convRow);
      if (existingMsg) {
        const sender = existingMsg.sender_user_id;
        if (sender !== params.userId || existingMsg.body !== params.body) {
          throw new ConflictError('Idempotency key already used for another request', 'IDEMPOTENCY_CONFLICT');
        }
        return { message: mapMessage(existingMsg), deduplicated: true };
      }
      if (conv.state !== 'HUMAN' || conv.assignedUserId !== params.userId) {
        throw new ConflictError(
          'Conversation must be claimed in HUMAN state by the sending operator',
          'NOT_ASSIGNED_OPERATOR'
        );
      }

      const channelRow = db
        .prepare(`SELECT COALESCE(transport, provider) AS provider FROM channels WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, conv.channelId) as { provider: TransportProvider } | undefined;
      if (!channelRow) {
        throw new NotFoundError('Channel not found', 'CHANNEL_NOT_FOUND');
      }

      const now = new Date().toISOString();
      const nextSeq = conv.seq + 1;
      const messageId = randomUUID();

      const templateName = params.templateName?.trim() || null;
      const templateLanguage = templateName ? (params.templateLanguage?.trim() || 'pt_BR') : null;

      db.prepare(
        `INSERT INTO messages (
          id, tenant_id, conversation_id, seq, direction, actor, body,
          provider_message_id, client_request_id, created_at, sender_user_id,
          template_name, template_language
        ) VALUES (?, ?, ?, ?, 'outbound', 'human', ?, NULL, ?, ?, ?, ?, ?)`
      ).run(
        messageId,
        params.tenantId,
        params.conversationId,
        nextSeq,
        params.body,
        params.clientRequestId,
        now,
        params.userId,
        templateName,
        templateLanguage
      );

      db.prepare(
        `UPDATE conversations SET seq = ?, updated_at = ? WHERE tenant_id = ? AND id = ?`
      ).run(nextSeq, now, params.tenantId, params.conversationId);

      db.prepare(
        `INSERT INTO outbox (
          id, tenant_id, conversation_id, message_id, expected_epoch, provider,
          payload_json, state, attempts, next_attempt_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, ?, ?, ?)`
      ).run(
        randomUUID(),
        params.tenantId,
        params.conversationId,
        messageId,
        conv.epoch,
        channelRow.provider,
        JSON.stringify({
          body: params.body,
          ...(templateName ? { templateName, templateLanguage } : {})
        }),
        now,
        now,
        now
      );

      return {
        message: {
          id: messageId,
          tenantId: params.tenantId,
          conversationId: params.conversationId,
          seq: nextSeq,
          direction: 'outbound',
          actor: 'human',
          body: params.body,
          providerMessageId: null,
          clientRequestId: params.clientRequestId,
          createdAt: now
        },
        deduplicated: false
      };
    });
  }

  /**
   * Enqueues a bot reply only if the conversation is still in BOT state at expectedEpoch.
   * Discards stale responses silently if a human took over during LLM inference (T04).
   */
  enqueueBotReply(params: {
    tenantId: string;
    conversationId: string;
    expectedEpoch: number;
    body: string;
  }): { accepted: boolean; messageId?: string } {
    return this.sqlite.withImmediateTransaction((db) => {
      const convRow = db
        .prepare(`SELECT * FROM conversations WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.conversationId) as Record<string, unknown> | undefined;
      if (!convRow) {
        return { accepted: false };
      }
      const conv = mapConversation(convRow);
      if (conv.state !== 'BOT' || conv.epoch !== params.expectedEpoch) {
        return { accepted: false };
      }

      const channelRow = db
        .prepare(`SELECT COALESCE(transport, provider) AS provider FROM channels WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, conv.channelId) as { provider: TransportProvider } | undefined;
      if (!channelRow) {
        return { accepted: false };
      }

      const now = new Date().toISOString();
      const nextSeq = conv.seq + 1;
      const messageId = randomUUID();

      db.prepare(
        `INSERT INTO messages (
          id, tenant_id, conversation_id, seq, direction, actor, body,
          provider_message_id, client_request_id, created_at
        ) VALUES (?, ?, ?, ?, 'outbound', 'bot', ?, NULL, NULL, ?)`
      ).run(messageId, params.tenantId, params.conversationId, nextSeq, params.body, now);

      db.prepare(
        `UPDATE conversations SET seq = ?, updated_at = ? WHERE tenant_id = ? AND id = ?`
      ).run(nextSeq, now, params.tenantId, params.conversationId);

      db.prepare(
        `INSERT INTO outbox (
          id, tenant_id, conversation_id, message_id, expected_epoch, provider,
          payload_json, state, attempts, next_attempt_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, ?, ?, ?)`
      ).run(
        randomUUID(),
        params.tenantId,
        params.conversationId,
        messageId,
        conv.epoch,
        channelRow.provider,
        JSON.stringify({ body: params.body }),
        now,
        now,
        now
      );

      return { accepted: true, messageId };
    });
  }

  /**
   * Transitions a BOT conversation to QUEUED when LLM fails, times out, or requests handoff.
   * Respects expectedEpoch so it never overrides a concurrent human claim.
   */
  handoffBySystem(params: {
    tenantId: string;
    conversationId: string;
    expectedEpoch: number;
    reason: string;
    optionalReplyBody?: string;
    department?: string | null;
  }): boolean {
    return this.sqlite.withImmediateTransaction((db) => {
      const convRow = db
        .prepare(`SELECT * FROM conversations WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.conversationId) as Record<string, unknown> | undefined;
      if (!convRow) return false;
      const conv = mapConversation(convRow);
      if (conv.state !== 'BOT' || conv.epoch !== params.expectedEpoch) {
        return false;
      }

      const now = new Date().toISOString();
      const nextEpoch = conv.epoch + 1;
      let nextSeq = conv.seq;

      if (params.optionalReplyBody && params.optionalReplyBody.trim().length > 0) {
        const channelRow = db
          .prepare(`SELECT COALESCE(transport, provider) AS provider FROM channels WHERE tenant_id = ? AND id = ?`)
          .get(params.tenantId, conv.channelId) as { provider: TransportProvider } | undefined;
        if (channelRow) {
          nextSeq += 1;
          const messageId = randomUUID();
          db.prepare(
            `INSERT INTO messages (
              id, tenant_id, conversation_id, seq, direction, actor, body,
              provider_message_id, client_request_id, created_at
            ) VALUES (?, ?, ?, ?, 'outbound', 'bot', ?, NULL, NULL, ?)`
          ).run(messageId, params.tenantId, params.conversationId, nextSeq, params.optionalReplyBody, now);

          db.prepare(
            `INSERT INTO outbox (
              id, tenant_id, conversation_id, message_id, expected_epoch, provider,
              payload_json, state, attempts, next_attempt_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, ?, ?, ?)`
          ).run(
            randomUUID(),
            params.tenantId,
            params.conversationId,
            messageId,
            nextEpoch,
            channelRow.provider,
            JSON.stringify({ body: params.optionalReplyBody }),
            now,
            now,
            now
          );
        }
      }

      const targetDept = params.department?.trim() || null;
      db.prepare(
        `UPDATE conversations
         SET state = 'QUEUED', epoch = ?, seq = ?, department = COALESCE(?, department), updated_at = ?
         WHERE tenant_id = ? AND id = ?`
      ).run(nextEpoch, nextSeq, targetDept, now, params.tenantId, params.conversationId);

      db.prepare(
        `INSERT INTO audit_logs (
          id, tenant_id, actor_user_id, action, resource_type, resource_id,
          result, correlation_id, metadata_json, created_at
        ) VALUES (?, ?, NULL, 'conversation:system_handoff', 'conversation', ?, 'success', ?, ?, ?)`
      ).run(
        randomUUID(),
        params.tenantId,
        params.conversationId,
        randomUUID(),
        JSON.stringify({ reason: params.reason, ...(targetDept ? { department: targetDept } : {}) }),
        now
      );

      return true;
    });
  }
}

export interface InboxItem {
  id: string;
  tenantId: string;
  provider: string;
  account: string;
  eventKey: string;
  payloadJson: string;
  state: InboxState;
  attempts: number;
}

export interface OutboxItem {
  id: string;
  tenantId: string;
  conversationId: string;
  messageId: string;
  expectedEpoch: number;
  provider: string;
  payloadJson: string;
  state: OutboxState;
  attempts: number;
  providerMessageId: string | null;
}

export class InboxOutboxRepository {
  constructor(private readonly sqlite: SqliteDatabase) {}

  /** Inserts an inbox event idempotently. Returns duplicated=true if (provider, account, eventKey) already exists. */
  enqueueInbox(params: {
    tenantId: string;
    provider: TransportProvider;
    account: string;
    eventKey: string;
    payload: unknown;
    quarantineCode?: string;
  }, db: DatabaseSync = this.sqlite.db): { id: string; duplicated: boolean } {
    const id = randomUUID();
    const now = new Date().toISOString();
    const res = db
      .prepare(
        `INSERT INTO inbox (
          id, tenant_id, provider, account, event_key, payload_json,
          state, error_code, attempts, next_attempt_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
        ON CONFLICT(provider, account, event_key) DO NOTHING`
      )
      .run(
        id,
        params.tenantId,
        params.provider,
        params.account,
        params.eventKey,
        JSON.stringify(params.payload),
        params.quarantineCode ? 'QUARANTINED' : 'PENDING',
        params.quarantineCode ?? null,
        now,
        now
      );

    if (res.changes === 0) {
      const existing = db
        .prepare(
          `SELECT id FROM inbox WHERE provider = ? AND account = ? AND event_key = ?`
        )
        .get(params.provider, params.account, params.eventKey) as { id: string };
      return { id: existing.id, duplicated: true };
    }
    return { id, duplicated: false };
  }

  recordWhatsAppReceipt(digest: string, unrouted: number, db: DatabaseSync): boolean {
    return db.prepare(
      `INSERT INTO whatsapp_webhook_receipts (digest, unrouted_count, received_at)
       VALUES (?, ?, ?) ON CONFLICT(digest) DO NOTHING`
    ).run(digest, unrouted, new Date().toISOString()).changes > 0;
  }

  claimNextInbox(leaseOwner: string, provider: TransportProvider, leaseSeconds = 30): InboxItem | null {
    return this.sqlite.withImmediateTransaction((db) => {
      const now = new Date();
      const nowIso = now.toISOString();
      const leaseUntil = new Date(now.getTime() + leaseSeconds * 1000).toISOString();
      const row = db
        .prepare(
          `SELECT * FROM inbox
           WHERE provider = ? AND ((state = 'PENDING' AND next_attempt_at <= ?)
              OR (state = 'PROCESSING' AND lease_until <= ?))
           ORDER BY created_at ASC LIMIT 1`
        )
        .get(provider, nowIso, nowIso) as Record<string, unknown> | undefined;

      if (!row) return null;

      db.prepare(
        `UPDATE inbox
         SET state = 'PROCESSING', attempts = attempts + 1, lease_owner = ?, lease_until = ?
         WHERE id = ?`
      ).run(leaseOwner, leaseUntil, String(row.id));

      return {
        id: String(row.id),
        tenantId: String(row.tenant_id),
        provider: String(row.provider),
        account: String(row.account),
        eventKey: String(row.event_key),
        payloadJson: String(row.payload_json),
        state: 'PROCESSING',
        attempts: Number(row.attempts) + 1
      };
    });
  }

  markInboxProcessed(inboxId: string, db: DatabaseSync = this.sqlite.db): void {
    db.prepare(
      `UPDATE inbox SET state = 'PROCESSED', lease_owner = NULL, lease_until = NULL WHERE id = ?`
    ).run(inboxId);
  }

  markInboxFailed(inboxId: string, errorCode: string, quarantine = false): void {
    this.sqlite.db
      .prepare(
        `UPDATE inbox
         SET state = ?, error_code = ?, lease_owner = NULL, lease_until = NULL
         WHERE id = ?`
      )
      .run(quarantine ? 'QUARANTINED' : 'FAILED', errorCode, inboxId);
  }

  claimNextOutbox(leaseOwner: string, leaseSeconds = 30, providers: TransportProvider[] = ['simulator']): OutboxItem | null {
    return this.sqlite.withImmediateTransaction((db) => {
      const now = new Date();
      const nowIso = now.toISOString();
      const leaseUntil = new Date(now.getTime() + leaseSeconds * 1000).toISOString();
      // An expired external attempt may already have reached its provider.
      db.prepare(
        `UPDATE outbox
         SET state = 'UNKNOWN', error_code = 'EXPIRED_SEND_LEASE', lease_owner = NULL,
             lease_until = NULL, updated_at = ?
         WHERE provider <> 'simulator' AND state = 'SENDING' AND lease_until <= ?`
      ).run(nowIso, nowIso);
      const row = db
        .prepare(
          `SELECT * FROM outbox
           WHERE provider IN (${providers.map(() => '?').join(', ')})
             AND ((state = 'PENDING' AND next_attempt_at <= ?)
               OR (provider = 'simulator' AND state = 'SENDING' AND lease_until <= ?))
           ORDER BY created_at ASC LIMIT 1`
        )
        .get(...providers, nowIso, nowIso) as Record<string, unknown> | undefined;

      if (!row) return null;

      db.prepare(
        `UPDATE outbox
         SET state = 'SENDING', attempts = attempts + 1, lease_owner = ?, lease_until = ?, updated_at = ?
         WHERE id = ?`
      ).run(leaseOwner, leaseUntil, nowIso, String(row.id));

      return {
        id: String(row.id),
        tenantId: String(row.tenant_id),
        conversationId: String(row.conversation_id),
        messageId: String(row.message_id),
        expectedEpoch: Number(row.expected_epoch),
        provider: String(row.provider),
        payloadJson: String(row.payload_json),
        state: 'SENDING',
        attempts: Number(row.attempts) + 1,
        providerMessageId: row.provider_message_id === null ? null : String(row.provider_message_id)
      };
    });
  }

  listOutboxByTenant(tenantId: string, limit = 50): OutboxItem[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT * FROM outbox WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?`
      )
      .all(tenantId, Math.min(Math.max(limit, 1), 100)) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      tenantId: String(row.tenant_id),
      conversationId: String(row.conversation_id),
      messageId: String(row.message_id),
      expectedEpoch: Number(row.expected_epoch),
      provider: String(row.provider),
      payloadJson: String(row.payload_json),
      state: row.state as OutboxState,
      attempts: Number(row.attempts),
      providerMessageId: row.provider_message_id === null ? null : String(row.provider_message_id)
    }));
  }
}

function mapTenant(row: Record<string, unknown>): Tenant {
  return {
    id: String(row.id),
    slug: String(row.slug),
    name: String(row.name),
    status: row.status as 'active' | 'suspended',
    automationEnabled: Boolean(row.automation_enabled),
    createdAt: String(row.created_at)
  };
}

function mapChannel(row: Record<string, unknown>): Channel {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    provider: row.provider as Provider,
    externalAccount: String(row.external_account),
    externalNumber: String(row.external_number),
    secretRef: row.secret_ref === null ? null : String(row.secret_ref),
    active: Boolean(row.active),
    createdAt: String(row.created_at)
  };
}

function mapConversation(row: Record<string, unknown>): Conversation {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    channelId: String(row.channel_id),
    contactId: String(row.contact_id),
    state: row.state as ConversationState,
    epoch: Number(row.epoch),
    seq: Number(row.seq),
    assignedUserId: row.assigned_user_id === null ? null : String(row.assigned_user_id),
    department: row.department === null ? null : String(row.department),
    lastCustomerAt: row.last_customer_at === null ? null : String(row.last_customer_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

function mapMessage(row: Record<string, unknown>): Message {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    conversationId: String(row.conversation_id),
    seq: Number(row.seq),
    direction: row.direction as 'inbound' | 'outbound',
    actor: row.actor as Message['actor'],
    body: String(row.body),
    providerMessageId: row.provider_message_id === null ? null : String(row.provider_message_id),
    clientRequestId: row.client_request_id === null ? null : String(row.client_request_id),
    ...(row.send_state ? { delivery: {
      state: row.send_state as OutboxState,
      status: row.delivery_status === null ? null : String(row.delivery_status),
      failed: Boolean(row.delivery_failed),
      errorCode: row.send_error_code === null ? null : String(row.send_error_code)
    } } : {}),
    createdAt: String(row.created_at)
  };
}

export class WorkflowRepository {
  constructor(private readonly sqlite: SqliteDatabase) {}

  createDefinition(params: {
    tenantId: string;
    name: string;
    version: number;
    systemPrompt: string;
    fields: WorkflowFieldDefinition[];
    stages?: WorkflowStageDefinition[];
    completionMessage?: string | null;
    targetDepartment?: string | null;
    handoffDepartment?: string | null;
    exportOnComplete?: boolean;
  }): WorkflowDefinition {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const completionMessage = params.completionMessage ?? null;
    const stages = params.stages ?? [];
    const targetDepartment = params.targetDepartment?.trim().toLowerCase() || null;
    const handoffDepartment = params.handoffDepartment?.trim().toLowerCase() || null;
    const exportOnComplete = params.exportOnComplete ?? true;
    this.sqlite.withImmediateTransaction((db) => {
      db.prepare(`UPDATE workflow_definitions SET active = 0 WHERE tenant_id = ? AND active = 1`).run(
        params.tenantId
      );
      db.prepare(
        `INSERT INTO workflow_definitions (
          id, tenant_id, name, version, system_prompt, fields_json, stages_json,
          completion_message, target_department, handoff_department, export_on_complete,
          active, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
      ).run(
        id,
        params.tenantId,
        params.name,
        params.version,
        params.systemPrompt,
        JSON.stringify(params.fields),
        JSON.stringify(stages),
        completionMessage,
        targetDepartment,
        handoffDepartment,
        exportOnComplete ? 1 : 0,
        createdAt
      );
    });
    return {
      id,
      tenantId: params.tenantId,
      name: params.name,
      version: params.version,
      systemPrompt: params.systemPrompt,
      fields: params.fields,
      stages,
      completionMessage,
      targetDepartment,
      handoffDepartment,
      exportOnComplete,
      active: true,
      createdAt
    };
  }

  getActiveDefinition(tenantId: string): WorkflowDefinition | null {
    const row = this.sqlite.db
      .prepare(
        `SELECT * FROM workflow_definitions
         WHERE tenant_id = ? AND active = 1
         ORDER BY version DESC LIMIT 1`
      )
      .get(tenantId) as Record<string, unknown> | undefined;
    return row ? mapWorkflowDefinition(row) : null;
  }

  getDefinitionById(tenantId: string, definitionId: string): WorkflowDefinition | null {
    const row = this.sqlite.db
      .prepare(`SELECT * FROM workflow_definitions WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, definitionId) as Record<string, unknown> | undefined;
    return row ? mapWorkflowDefinition(row) : null;
  }

  listDefinitions(tenantId: string): WorkflowDefinition[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT * FROM workflow_definitions
         WHERE tenant_id = ?
         ORDER BY active DESC, version DESC, created_at DESC`
      )
      .all(tenantId) as Array<Record<string, unknown>>;
    return rows.map(mapWorkflowDefinition);
  }

  replaceFieldsByOperator(params: {
    tenantId: string;
    conversationId: string;
    fields: Record<string, string | number | null>;
    nextState?: 'COLLECTING' | 'COMPLETED' | 'HANDOFF';
  }): WorkflowInstance {
    const activeDef = this.getActiveDefinition(params.tenantId);
    let inst = this.getInstanceByConversation(params.tenantId, params.conversationId);
    if (!inst) {
      if (!activeDef) {
        throw new NotFoundError('No active workflow definition for tenant', 'WORKFLOW_NOT_FOUND');
      }
      inst = this.getOrCreateInstance(params.tenantId, params.conversationId, activeDef);
    }

    return this.sqlite.withImmediateTransaction((db) => {
      const row = db
        .prepare(`SELECT * FROM workflow_instances WHERE tenant_id = ? AND conversation_id = ?`)
        .get(params.tenantId, params.conversationId) as Record<string, unknown> | undefined;
      if (!row) {
        throw new NotFoundError('Workflow instance not found', 'WORKFLOW_NOT_FOUND');
      }
      const current = mapWorkflowInstance(row);
      const updatedFields: Record<string, string | number | null> = { ...current.fields };
      for (const [k, v] of Object.entries(params.fields)) {
        if (v === null || v === undefined || String(v).trim() === '') {
          updatedFields[k] = null;
        } else {
          updatedFields[k] = typeof v === 'number' ? v : String(v).trim();
        }
      }

      const now = new Date().toISOString();
      const nextState = params.nextState ?? current.state;
      const nextRevision = current.revision + 1;
      db.prepare(
        `UPDATE workflow_instances
         SET fields_json = ?, state = ?, revision = ?, updated_at = ?
         WHERE tenant_id = ? AND conversation_id = ?`
      ).run(
        JSON.stringify(updatedFields),
        nextState,
        nextRevision,
        now,
        params.tenantId,
        params.conversationId
      );

      return {
        ...current,
        fields: updatedFields,
        state: nextState,
        revision: nextRevision,
        updatedAt: now
      };
    });
  }

  getOrCreateInstance(
    tenantId: string,
    conversationId: string,
    definition: WorkflowDefinition
  ): WorkflowInstance {
    return this.sqlite.withImmediateTransaction((db) => {
      const existing = db
        .prepare(
          `SELECT * FROM workflow_instances WHERE tenant_id = ? AND conversation_id = ?`
        )
        .get(tenantId, conversationId) as Record<string, unknown> | undefined;
      if (existing) {
        return mapWorkflowInstance(existing);
      }

      const id = randomUUID();
      const now = new Date().toISOString();
      const initialFields: Record<string, null> = {};
      for (const f of definition.fields) {
        initialFields[f.key] = null;
      }

      db.prepare(
        `INSERT INTO workflow_instances (
          id, tenant_id, conversation_id, definition_id, definition_version,
          fields_json, state, revision, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'COLLECTING', 1, ?, ?)`
      ).run(
        id,
        tenantId,
        conversationId,
        definition.id,
        definition.version,
        JSON.stringify(initialFields),
        now,
        now
      );

      return {
        id,
        tenantId,
        conversationId,
        definitionId: definition.id,
        definitionVersion: definition.version,
        fields: initialFields,
        state: 'COLLECTING',
        revision: 1,
        exportedAt: null,
        createdAt: now,
        updatedAt: now
      };
    });
  }

  getInstanceByConversation(tenantId: string, conversationId: string): WorkflowInstance | null {
    const row = this.sqlite.db
      .prepare(
        `SELECT * FROM workflow_instances WHERE tenant_id = ? AND conversation_id = ?`
      )
      .get(tenantId, conversationId) as Record<string, unknown> | undefined;
    return row ? mapWorkflowInstance(row) : null;
  }

  /**
   * Merges newly extracted non-null fields into the workflow instance without overwriting
   * previously collected values unless a new non-empty value is provided.
   */
  mergeFields(params: {
    tenantId: string;
    conversationId: string;
    extractedFields: Record<string, string | number | null | undefined>;
    nextState?: 'COLLECTING' | 'COMPLETED' | 'HANDOFF';
  }): WorkflowInstance | null {
    return this.sqlite.withImmediateTransaction((db) => {
      const row = db
        .prepare(
          `SELECT * FROM workflow_instances WHERE tenant_id = ? AND conversation_id = ?`
        )
        .get(params.tenantId, params.conversationId) as Record<string, unknown> | undefined;
      if (!row) return null;
      const current = mapWorkflowInstance(row);
      const merged: Record<string, string | number | null> = { ...current.fields };

      for (const [key, val] of Object.entries(params.extractedFields)) {
        if (val !== null && val !== undefined && String(val).trim() !== '') {
          merged[key] = val;
        }
      }

      const now = new Date().toISOString();
      const nextState = params.nextState ?? current.state;
      const nextRevision = current.revision + 1;

      db.prepare(
        `UPDATE workflow_instances
         SET fields_json = ?, state = ?, revision = ?, updated_at = ?
         WHERE tenant_id = ? AND conversation_id = ?`
      ).run(
        JSON.stringify(merged),
        nextState,
        nextRevision,
        now,
        params.tenantId,
        params.conversationId
      );

      return {
        ...current,
        fields: merged,
        state: nextState,
        revision: nextRevision,
        updatedAt: now
      };
    });
  }
}

function mapWorkflowDefinition(row: Record<string, unknown>): WorkflowDefinition {
  let stages: WorkflowStageDefinition[] = [];
  if (row.stages_json) {
    try {
      const parsed = JSON.parse(String(row.stages_json));
      if (Array.isArray(parsed)) stages = parsed as WorkflowStageDefinition[];
    } catch {
      stages = [];
    }
  }
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    name: String(row.name),
    version: Number(row.version),
    systemPrompt: String(row.system_prompt),
    fields: JSON.parse(String(row.fields_json)) as WorkflowFieldDefinition[],
    stages,
    completionMessage:
      row.completion_message === null || row.completion_message === undefined
        ? null
        : String(row.completion_message),
    targetDepartment:
      row.target_department === null || row.target_department === undefined
        ? null
        : String(row.target_department),
    handoffDepartment:
      row.handoff_department === null || row.handoff_department === undefined
        ? null
        : String(row.handoff_department),
    exportOnComplete:
      row.export_on_complete === undefined ? true : Boolean(row.export_on_complete),
    active: Boolean(row.active),
    createdAt: String(row.created_at)
  };
}

function mapWorkflowInstance(row: Record<string, unknown>): WorkflowInstance {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    conversationId: String(row.conversation_id),
    definitionId: String(row.definition_id),
    definitionVersion: Number(row.definition_version),
    fields: JSON.parse(String(row.fields_json)) as Record<string, string | number | null>,
    state: row.state as WorkflowInstance['state'],
    revision: Number(row.revision),
    exportedAt: row.exported_at === null || row.exported_at === undefined ? null : String(row.exported_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}
