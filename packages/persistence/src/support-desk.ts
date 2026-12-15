import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  assertExpectedEpoch,
  ConflictError,
  NotFoundError,
  ValidationError,
  type Conversation,
  type ConversationState,
  type Department,
  type EnrichedConversation,
  type InternalNote,
  type OutboxState,
  type Provider,
  type TenantMetrics,
  type WorkflowInstance
} from '@maia/domain';
import type { SqliteDatabase } from './database.js';

const WINDOW_MS = 24 * 60 * 60 * 1000;
const DEFAULT_SLA_MINUTES = 15;

export class DepartmentRepository {
  constructor(private readonly sqlite: SqliteDatabase) {}

  listByTenant(tenantId: string): Department[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT id, tenant_id, slug, name, sla_minutes, active, created_at
         FROM departments
         WHERE tenant_id = ?
         ORDER BY name ASC`
      )
      .all(tenantId) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      tenantId: String(r.tenant_id),
      slug: String(r.slug),
      name: String(r.name),
      slaMinutes: Number(r.sla_minutes),
      active: Boolean(r.active),
      createdAt: String(r.created_at)
    }));
  }

  create(params: {
    tenantId: string;
    slug: string;
    name: string;
    slaMinutes?: number;
  }): Department {
    const slug = params.slug.trim().toLowerCase();
    const name = params.name.trim();
    const slaMinutes = params.slaMinutes ?? DEFAULT_SLA_MINUTES;
    if (!/^[a-z0-9_-]{2,48}$/.test(slug)) {
      throw new ValidationError('Department slug must be 2-48 lowercase letters, digits, hyphens, or underscores');
    }
    if (!name || name.length > 80) {
      throw new ValidationError('Department name must be 1-80 characters');
    }
    if (!Number.isInteger(slaMinutes) || slaMinutes < 1 || slaMinutes > 10080) {
      throw new ValidationError('sla_minutes must be an integer between 1 and 10080');
    }

    const id = randomUUID();
    const createdAt = new Date().toISOString();
    try {
      this.sqlite.db
        .prepare(
          `INSERT INTO departments (id, tenant_id, slug, name, sla_minutes, active, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?)`
        )
        .run(id, params.tenantId, slug, name, slaMinutes, createdAt);
    } catch (err) {
      if (err instanceof Error && err.message.includes('UNIQUE constraint failed')) {
        throw new ConflictError(`Department "${slug}" already exists`, 'DEPARTMENT_EXISTS');
      }
      throw err;
    }

    return {
      id,
      tenantId: params.tenantId,
      slug,
      name,
      slaMinutes,
      active: true,
      createdAt
    };
  }

  ensureDefaults(tenantId: string): void {
    const existing = this.listByTenant(tenantId);
    if (existing.length > 0) return;
    const defaults = [
      { slug: 'comercial', name: 'Comercial', slaMinutes: 15 },
      { slug: 'tecnico', name: 'Técnico / Pré-Impressão', slaMinutes: 30 },
      { slug: 'producao', name: 'Produção', slaMinutes: 60 }
    ];
    for (const d of defaults) {
      try {
        this.create({ tenantId, ...d });
      } catch {
        // Ignore if concurrently seeded
      }
    }
  }
}

export class InternalNoteRepository {
  constructor(private readonly sqlite: SqliteDatabase) {}

  listByConversation(tenantId: string, conversationId: string): InternalNote[] {
    const convExists = this.sqlite.db
      .prepare(`SELECT 1 FROM conversations WHERE tenant_id = ? AND id = ?`)
      .get(tenantId, conversationId);
    if (!convExists) {
      throw new NotFoundError('Conversation not found', 'CONVERSATION_NOT_FOUND');
    }

    const rows = this.sqlite.db
      .prepare(
        `SELECT n.id, n.tenant_id, n.conversation_id, n.author_user_id, n.body, n.created_at,
                u.display_name AS author_name
         FROM internal_notes n
         JOIN users u ON u.id = n.author_user_id
         WHERE n.tenant_id = ? AND n.conversation_id = ?
         ORDER BY n.created_at ASC, n.id ASC`
      )
      .all(tenantId, conversationId) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      tenantId: String(r.tenant_id),
      conversationId: String(r.conversation_id),
      authorUserId: String(r.author_user_id),
      authorName: String(r.author_name),
      body: String(r.body),
      createdAt: String(r.created_at)
    }));
  }

  /**
   * Appends an internal team note. Stored strictly in internal_notes; NEVER written to messages or outbox.
   */
  create(params: {
    tenantId: string;
    conversationId: string;
    authorUserId: string;
    body: string;
  }): InternalNote {
    const trimmed = params.body.trim();
    if (!trimmed || trimmed.length > 4000) {
      throw new ValidationError('Internal note body must be 1-4000 characters');
    }

    return this.sqlite.withImmediateTransaction((db) => {
      const convExists = db
        .prepare(`SELECT 1 FROM conversations WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.conversationId);
      if (!convExists) {
        throw new NotFoundError('Conversation not found', 'CONVERSATION_NOT_FOUND');
      }

      const authorRow = db
        .prepare(
          `SELECT u.display_name
           FROM memberships m
           JOIN users u ON u.id = m.user_id
           WHERE m.tenant_id = ? AND m.user_id = ? AND m.active = 1`
        )
        .get(params.tenantId, params.authorUserId) as { display_name: string } | undefined;
      if (!authorRow) {
        throw new NotFoundError('Author membership not found', 'MEMBER_NOT_FOUND');
      }

      const id = randomUUID();
      const createdAt = new Date().toISOString();
      db.prepare(
        `INSERT INTO internal_notes (id, tenant_id, conversation_id, author_user_id, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(id, params.tenantId, params.conversationId, params.authorUserId, trimmed, createdAt);

      return {
        id,
        tenantId: params.tenantId,
        conversationId: params.conversationId,
        authorUserId: params.authorUserId,
        authorName: authorRow.display_name,
        body: trimmed,
        createdAt
      };
    });
  }
}

export class SupportDeskRepository {
  constructor(private readonly sqlite: SqliteDatabase) {}

  listEnrichedConversations(params: {
    tenantId: string;
    userId: string;
    state?: ConversationState;
    queue?: 'mine' | 'waiting' | 'bot' | 'closed' | 'all';
    department?: string;
    search?: string;
    limit?: number;
  }): EnrichedConversation[] {
    const safeLimit = Math.min(Math.max(params.limit ?? 50, 1), 100);
    const clauses: string[] = ['c.tenant_id = ?'];
    const args: Array<string | number> = [params.tenantId];

    if (params.state) {
      clauses.push('c.state = ?');
      args.push(params.state);
    } else if (params.queue && params.queue !== 'all') {
      if (params.queue === 'mine') {
        clauses.push(`c.state = 'HUMAN' AND c.assigned_user_id = ?`);
        args.push(params.userId);
      } else if (params.queue === 'waiting') {
        clauses.push(`c.state = 'QUEUED'`);
      } else if (params.queue === 'bot') {
        clauses.push(`c.state = 'BOT'`);
      } else if (params.queue === 'closed') {
        clauses.push(`c.state = 'CLOSED'`);
      }
    }

    if (params.department) {
      clauses.push('c.department = ?');
      args.push(params.department);
    }

    if (params.search && params.search.trim().length > 0) {
      const like = `%${params.search.trim().toLowerCase()}%`;
      clauses.push(
        `(LOWER(COALESCE(ct.display_name, '')) LIKE ? OR LOWER(COALESCE(ci.value, '')) LIKE ? OR LOWER(c.id) LIKE ?)`
      );
      args.push(like, like, like);
    }

    args.push(safeLimit);

    const rows = this.sqlite.db
      .prepare(
        `SELECT c.*,
                ct.display_name AS contact_name,
                ci.value AS contact_identity,
                u.display_name AS assigned_user_name,
                ch.provider AS channel_provider,
                wi.state AS workflow_state,
                COALESCE(d.sla_minutes, ${DEFAULT_SLA_MINUTES}) AS sla_minutes,
                (SELECT m.body FROM messages m
                 WHERE m.tenant_id = c.tenant_id AND m.conversation_id = c.id
                 ORDER BY m.seq DESC LIMIT 1) AS last_message_preview
         FROM conversations c
         JOIN contacts ct ON ct.tenant_id = c.tenant_id AND ct.id = c.contact_id
         JOIN channels ch ON ch.tenant_id = c.tenant_id AND ch.id = c.channel_id
         LEFT JOIN contact_identities ci ON ci.id = (
           SELECT id FROM contact_identities
           WHERE tenant_id = c.tenant_id AND contact_id = c.contact_id
           ORDER BY created_at ASC LIMIT 1
         )
         LEFT JOIN users u ON u.id = c.assigned_user_id
         LEFT JOIN workflow_instances wi ON wi.tenant_id = c.tenant_id AND wi.conversation_id = c.id
         LEFT JOIN departments d ON d.tenant_id = c.tenant_id AND d.slug = c.department
         WHERE ${clauses.join(' AND ')}
         ORDER BY c.updated_at DESC, c.id DESC
         LIMIT ?`
      )
      .all(...args) as Array<Record<string, unknown>>;

    const nowMs = Date.now();
    return rows.map((row) => {
      const lastCustomerAt = row.last_customer_at === null ? null : String(row.last_customer_at);
      const lastCustomerMs = lastCustomerAt ? Date.parse(lastCustomerAt) : NaN;
      const windowOpen =
        Number.isFinite(lastCustomerMs) &&
        (lastCustomerMs > nowMs || nowMs - lastCustomerMs < WINDOW_MS);
      const state = row.state as ConversationState;
      const updatedMs = Date.parse(String(row.updated_at));
      const waitingSeconds =
        state === 'QUEUED' && Number.isFinite(updatedMs)
          ? Math.max(0, Math.floor((nowMs - updatedMs) / 1000))
          : 0;
      const slaMinutes = Number(row.sla_minutes ?? DEFAULT_SLA_MINUTES);
      const slaBreached = state === 'QUEUED' && waitingSeconds >= slaMinutes * 60;

      return {
        id: String(row.id),
        tenantId: String(row.tenant_id),
        channelId: String(row.channel_id),
        contactId: String(row.contact_id),
        state,
        epoch: Number(row.epoch),
        seq: Number(row.seq),
        assignedUserId: row.assigned_user_id === null ? null : String(row.assigned_user_id),
        department: row.department === null ? null : String(row.department),
        lastCustomerAt,
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
        contactName: row.contact_name === null ? null : String(row.contact_name),
        contactIdentity: row.contact_identity === null ? null : String(row.contact_identity),
        assignedUserName: row.assigned_user_name === null ? null : String(row.assigned_user_name),
        channelProvider: row.channel_provider as Provider,
        workflowState:
          row.workflow_state === null ? null : (row.workflow_state as WorkflowInstance['state']),
        lastMessagePreview:
          row.last_message_preview === null ? null : String(row.last_message_preview).slice(0, 120),
        windowOpen,
        waitingSeconds,
        slaMinutes,
        slaBreached
      };
    });
  }

  /**
   * Transfers a conversation to another department queue or reassigns it to a specific active tenant member.
   * Serialized with expected_epoch fencing and atomic assignment history.
   */
  transferConversation(
    params: {
      tenantId: string;
      conversationId: string;
      expectedEpoch: number;
      actorUserId: string;
      canReassignOthers: boolean;
      toDepartment?: string | null;
      assignToUserId?: string | null;
    },
    db?: DatabaseSync
  ): Conversation {
    const run = (conn: DatabaseSync): Conversation => {
      const row = conn
        .prepare(`SELECT * FROM conversations WHERE tenant_id = ? AND id = ?`)
        .get(params.tenantId, params.conversationId) as Record<string, unknown> | undefined;
      if (!row) {
        throw new NotFoundError('Conversation not found', 'CONVERSATION_NOT_FOUND');
      }

      const currentState = row.state as ConversationState;
      const currentEpoch = Number(row.epoch);
      const currentAssigned = row.assigned_user_id === null ? null : String(row.assigned_user_id);
      const currentDept = row.department === null ? null : String(row.department);

      assertExpectedEpoch(currentEpoch, params.expectedEpoch);
      if (currentState === 'CLOSED') {
        throw new ValidationError('Closed conversations must be reopened before transfer', 'INVALID_STATE_TRANSITION');
      }
      if (
        currentState === 'HUMAN' &&
        currentAssigned !== null &&
        currentAssigned !== params.actorUserId &&
        !params.canReassignOthers
      ) {
        throw new ConflictError('Conversation is assigned to another operator', 'NOT_ASSIGNED_OPERATOR');
      }

      let nextDepartment = params.toDepartment !== undefined ? params.toDepartment : currentDept;
      if (nextDepartment !== null) {
        nextDepartment = nextDepartment.trim().toLowerCase() || null;
      }

      let nextState: ConversationState = 'QUEUED';
      let nextAssigned: string | null = null;

      if (params.assignToUserId) {
        const targetMember = conn
          .prepare(
            `SELECT m.user_id, m.department
             FROM memberships m
             JOIN users u ON u.id = m.user_id
             WHERE m.tenant_id = ? AND m.user_id = ? AND m.active = 1 AND u.active = 1`
          )
          .get(params.tenantId, params.assignToUserId) as
          | { user_id: string; department: string | null }
          | undefined;
        if (!targetMember) {
          throw new NotFoundError('Target operator not found or inactive in tenant', 'MEMBER_NOT_FOUND');
        }
        nextState = 'HUMAN';
        nextAssigned = targetMember.user_id;
        if (params.toDepartment === undefined && targetMember.department) {
          nextDepartment = targetMember.department;
        }
      }

      const now = new Date().toISOString();
      const nextEpoch = currentEpoch + 1;

      conn
        .prepare(
          `UPDATE assignments SET ended_at = ?
           WHERE tenant_id = ? AND conversation_id = ? AND ended_at IS NULL`
        )
        .run(now, params.tenantId, params.conversationId);

      if (nextState === 'HUMAN' && nextAssigned) {
        conn
          .prepare(
            `INSERT INTO assignments (id, tenant_id, conversation_id, user_id, started_at, ended_at)
             VALUES (?, ?, ?, ?, ?, NULL)`
          )
          .run(randomUUID(), params.tenantId, params.conversationId, nextAssigned, now);
      }

      conn
        .prepare(
          `UPDATE conversations
           SET state = ?, epoch = ?, assigned_user_id = ?, department = ?, updated_at = ?
           WHERE tenant_id = ? AND id = ?`
        )
        .run(nextState, nextEpoch, nextAssigned, nextDepartment, now, params.tenantId, params.conversationId);

      return {
        id: String(row.id),
        tenantId: String(row.tenant_id),
        channelId: String(row.channel_id),
        contactId: String(row.contact_id),
        state: nextState,
        epoch: nextEpoch,
        seq: Number(row.seq),
        assignedUserId: nextAssigned,
        department: nextDepartment,
        lastCustomerAt: row.last_customer_at === null ? null : String(row.last_customer_at),
        createdAt: String(row.created_at),
        updatedAt: now
      };
    };

    return db ? run(db) : this.sqlite.withImmediateTransaction(run);
  }

  getTenantMetrics(tenantId: string): TenantMetrics {
    const countsByState: Record<ConversationState, number> = {
      BOT: 0,
      QUEUED: 0,
      HUMAN: 0,
      CLOSED: 0
    };
    const stateRows = this.sqlite.db
      .prepare(`SELECT state, COUNT(*) AS total FROM conversations WHERE tenant_id = ? GROUP BY state`)
      .all(tenantId) as Array<{ state: ConversationState; total: number }>;
    for (const r of stateRows) {
      countsByState[r.state] = Number(r.total);
    }

    const queuedRows = this.sqlite.db
      .prepare(
        `SELECT c.updated_at, COALESCE(d.sla_minutes, ${DEFAULT_SLA_MINUTES}) AS sla_minutes
         FROM conversations c
         LEFT JOIN departments d ON d.tenant_id = c.tenant_id AND d.slug = c.department
         WHERE c.tenant_id = ? AND c.state = 'QUEUED'`
      )
      .all(tenantId) as Array<{ updated_at: string; sla_minutes: number }>;

    const nowMs = Date.now();
    let totalWait = 0;
    let breachedSlaCount = 0;
    for (const q of queuedRows) {
      const waitSec = Math.max(0, Math.floor((nowMs - Date.parse(q.updated_at)) / 1000));
      totalWait += waitSec;
      if (waitSec >= Number(q.sla_minutes) * 60) breachedSlaCount += 1;
    }

    const outboxByState: Record<OutboxState, number> = {
      PENDING: 0,
      SENDING: 0,
      ACCEPTED: 0,
      UNKNOWN: 0,
      FAILED: 0,
      CANCELLED: 0
    };
    const outboxRows = this.sqlite.db
      .prepare(`SELECT state, COUNT(*) AS total FROM outbox WHERE tenant_id = ? GROUP BY state`)
      .all(tenantId) as Array<{ state: OutboxState; total: number }>;
    for (const r of outboxRows) {
      outboxByState[r.state] = Number(r.total);
    }

    const failedRow = this.sqlite.db
      .prepare(`SELECT COUNT(*) AS total FROM outbox WHERE tenant_id = ? AND delivery_failed = 1`)
      .get(tenantId) as { total: number };

    return {
      countsByState,
      waitingCount: queuedRows.length,
      breachedSlaCount,
      avgWaitSeconds: queuedRows.length > 0 ? Math.round(totalWait / queuedRows.length) : 0,
      outboxByState,
      deliveryFailedCount: Number(failedRow?.total ?? 0)
    };
  }
}
