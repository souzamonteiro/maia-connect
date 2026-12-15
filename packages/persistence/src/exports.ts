import { createHmac, randomUUID } from 'node:crypto';
import {
  NotFoundError,
  ValidationError,
  type WorkflowExportDelivery,
  type WorkflowExportDestination,
  type WorkflowFieldDefinition
} from '@maia/domain';
import type { SqliteDatabase } from './database.js';

export interface CanonicalWorkflowExportRecord {
  schema_version: 'maia-connect.workflow-export.v1';
  tenant_id: string;
  tenant_slug: string;
  conversation_id: string;
  conversation_state: string;
  department: string | null;
  assigned_user_email: string | null;
  contact: {
    id: string;
    name: string | null;
    identity_type: string | null;
    identity_value: string | null;
  };
  workflow: {
    definition_id: string;
    name: string;
    version: number;
    instance_id: string;
    state: 'COLLECTING' | 'COMPLETED' | 'HANDOFF';
    revision: number;
    schema_fields: WorkflowFieldDefinition[];
  };
  collected_data: Record<string, string | number | null>;
  created_at: string;
  updated_at: string;
  exported_at: string | null;
}

const BLOCKED_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  '0.0.0.0',
  '::',
  '[::]'
]);

/** Validates outbound ERP webhook destination URL (SSRF protection). */
export function validateExportWebhookUrl(rawUrl: string, allowInsecureHttp = false): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ValidationError('Invalid export webhook URL', 'INVALID_EXPORT_URL');
  }
  const isHttps = parsed.protocol === 'https:';
  const isHttp = parsed.protocol === 'http:';
  if (!isHttps && !(isHttp && allowInsecureHttp)) {
    throw new ValidationError(
      'Export webhook URL must use https:// (or set ALLOW_INSECURE_EXPORT_WEBHOOK=true for local dev)',
      'INSECURE_EXPORT_URL'
    );
  }
  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_HOSTS.has(host) || host.startsWith('169.254.') || host.startsWith('fe80:')) {
    throw new ValidationError('Blocked metadata or link-local webhook destination', 'BLOCKED_EXPORT_URL');
  }
  if (!allowInsecureHttp && (host === 'localhost' || host === '127.0.0.1' || host === '::1')) {
    throw new ValidationError('Loopback webhook URL requires ALLOW_INSECURE_EXPORT_WEBHOOK=true', 'BLOCKED_EXPORT_URL');
  }
  return parsed.toString();
}

/** Formats canonical export records into RFC 4180 UTF-8 CSV with dynamic workflow columns and formula neutralization. */
export function formatExportsAsCsv(records: CanonicalWorkflowExportRecord[]): string {
  const dynamicKeys: string[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    for (const f of r.workflow.schema_fields) {
      if (!seen.has(f.key)) {
        seen.add(f.key);
        dynamicKeys.push(f.key);
      }
    }
    for (const k of Object.keys(r.collected_data)) {
      if (!seen.has(k)) {
        seen.add(k);
        dynamicKeys.push(k);
      }
    }
  }

  const fixedHeaders = [
    'tenant_slug',
    'conversation_id',
    'conversation_state',
    'department',
    'assigned_user_email',
    'contact_name',
    'contact_identity',
    'workflow_name',
    'workflow_version',
    'workflow_state',
    'revision',
    'updated_at',
    'exported_at'
  ];
  const headers = [...fixedHeaders, ...dynamicKeys];

  const escapeCell = (val: string | number | null | undefined): string => {
    if (val === null || val === undefined) return '';
    let text = String(val);
    // Neutralize CSV formula injection (=, +, @, leading tab/CR; allow negative numbers like -20)
    if (/^[=+@\t\r]/.test(text) || (/^-/.test(text) && Number.isNaN(Number(text)))) {
      text = `'${text}`;
    }
    if (/[",\r\n]/.test(text)) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  };

  const lines = [headers.map(escapeCell).join(',')];
  for (const r of records) {
    const fixedValues = [
      r.tenant_slug,
      r.conversation_id,
      r.conversation_state,
      r.department ?? '',
      r.assigned_user_email ?? '',
      r.contact.name ?? '',
      r.contact.identity_value ?? '',
      r.workflow.name,
      r.workflow.version,
      r.workflow.state,
      r.workflow.revision,
      r.updated_at,
      r.exported_at ?? ''
    ];
    const dynamicValues = dynamicKeys.map((k) => r.collected_data[k] ?? '');
    lines.push([...fixedValues, ...dynamicValues].map(escapeCell).join(','));
  }

  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

export class WorkflowExportRepository {
  constructor(private readonly sqlite: SqliteDatabase) {}

  buildExportRecord(tenantId: string, conversationId: string): CanonicalWorkflowExportRecord {
    const row = this.sqlite.db
      .prepare(
        `SELECT
           t.slug AS tenant_slug,
           c.id AS conversation_id,
           c.state AS conversation_state,
           c.department AS department,
           u.email AS assigned_user_email,
           ct.id AS contact_id,
           ct.display_name AS contact_name,
           (SELECT ci.type FROM contact_identities ci WHERE ci.tenant_id = c.tenant_id AND ci.contact_id = c.contact_id ORDER BY ci.verified DESC, ci.created_at ASC LIMIT 1) AS identity_type,
           (SELECT ci.value FROM contact_identities ci WHERE ci.tenant_id = c.tenant_id AND ci.contact_id = c.contact_id ORDER BY ci.verified DESC, ci.created_at ASC LIMIT 1) AS identity_value,
           wd.id AS definition_id,
           wd.name AS workflow_name,
           wd.fields_json AS schema_fields_json,
           wi.id AS instance_id,
           wi.definition_version AS definition_version,
           wi.fields_json AS collected_fields_json,
           wi.state AS workflow_state,
           wi.revision AS revision,
           wi.created_at AS created_at,
           wi.updated_at AS updated_at,
           wi.exported_at AS exported_at
         FROM workflow_instances wi
         JOIN workflow_definitions wd ON wd.id = wi.definition_id AND wd.tenant_id = wi.tenant_id
         JOIN conversations c ON c.id = wi.conversation_id AND c.tenant_id = wi.tenant_id
         JOIN tenants t ON t.id = wi.tenant_id
         JOIN contacts ct ON ct.id = c.contact_id AND ct.tenant_id = c.tenant_id
         LEFT JOIN users u ON u.id = c.assigned_user_id
         WHERE wi.tenant_id = ? AND wi.conversation_id = ?`
      )
      .get(tenantId, conversationId) as Record<string, unknown> | undefined;

    if (!row) {
      throw new NotFoundError('No workflow data collected for this conversation', 'WORKFLOW_EXPORT_NOT_FOUND');
    }
    return mapCanonicalRecord(tenantId, row);
  }

  listExportRecords(params: {
    tenantId: string;
    state?: 'COLLECTING' | 'COMPLETED' | 'HANDOFF';
    workflowName?: string;
    onlyUnexported?: boolean;
    limit?: number;
  }): CanonicalWorkflowExportRecord[] {
    const clauses = ['wi.tenant_id = ?'];
    const args: Array<string | number> = [params.tenantId];
    if (params.state) {
      clauses.push('wi.state = ?');
      args.push(params.state);
    }
    if (params.workflowName) {
      clauses.push('wd.name = ?');
      args.push(params.workflowName);
    }
    if (params.onlyUnexported) {
      clauses.push('wi.exported_at IS NULL');
    }
    const limit = Math.min(Math.max(params.limit ?? 100, 1), 1000);
    args.push(limit);

    const rows = this.sqlite.db
      .prepare(
        `SELECT
           t.slug AS tenant_slug,
           c.id AS conversation_id,
           c.state AS conversation_state,
           c.department AS department,
           u.email AS assigned_user_email,
           ct.id AS contact_id,
           ct.display_name AS contact_name,
           (SELECT ci.type FROM contact_identities ci WHERE ci.tenant_id = c.tenant_id AND ci.contact_id = c.contact_id ORDER BY ci.verified DESC, ci.created_at ASC LIMIT 1) AS identity_type,
           (SELECT ci.value FROM contact_identities ci WHERE ci.tenant_id = c.tenant_id AND ci.contact_id = c.contact_id ORDER BY ci.verified DESC, ci.created_at ASC LIMIT 1) AS identity_value,
           wd.id AS definition_id,
           wd.name AS workflow_name,
           wd.fields_json AS schema_fields_json,
           wi.id AS instance_id,
           wi.definition_version AS definition_version,
           wi.fields_json AS collected_fields_json,
           wi.state AS workflow_state,
           wi.revision AS revision,
           wi.created_at AS created_at,
           wi.updated_at AS updated_at,
           wi.exported_at AS exported_at
         FROM workflow_instances wi
         JOIN workflow_definitions wd ON wd.id = wi.definition_id AND wd.tenant_id = wi.tenant_id
         JOIN conversations c ON c.id = wi.conversation_id AND c.tenant_id = wi.tenant_id
         JOIN tenants t ON t.id = wi.tenant_id
         JOIN contacts ct ON ct.id = c.contact_id AND ct.tenant_id = c.tenant_id
         LEFT JOIN users u ON u.id = c.assigned_user_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY wi.updated_at DESC
         LIMIT ?`
      )
      .all(...args) as Array<Record<string, unknown>>;

    return rows.map((row) => mapCanonicalRecord(params.tenantId, row));
  }

  markInstancesExported(tenantId: string, conversationIds: string[]): string {
    const exportedAt = new Date().toISOString();
    if (conversationIds.length === 0) return exportedAt;
    this.sqlite.withImmediateTransaction((db) => {
      const stmt = db.prepare(
        `UPDATE workflow_instances SET exported_at = ? WHERE tenant_id = ? AND conversation_id = ?`
      );
      for (const cid of conversationIds) {
        stmt.run(exportedAt, tenantId, cid);
      }
    });
    return exportedAt;
  }

  getDestination(tenantId: string): WorkflowExportDestination | null {
    const row = this.sqlite.db
      .prepare(`SELECT * FROM workflow_export_destinations WHERE tenant_id = ?`)
      .get(tenantId) as Record<string, unknown> | undefined;
    return row ? mapDestination(row) : null;
  }

  getDestinationWithSecret(tenantId: string): (WorkflowExportDestination & { signingSecret: string }) | null {
    const row = this.sqlite.db
      .prepare(`SELECT * FROM workflow_export_destinations WHERE tenant_id = ?`)
      .get(tenantId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      ...mapDestination(row),
      signingSecret: String(row.signing_secret)
    };
  }

  upsertDestination(params: {
    tenantId: string;
    name: string;
    targetUrl: string;
    signingSecret?: string;
    triggerOnComplete: boolean;
    triggerOnHandoff: boolean;
    enabled: boolean;
    allowInsecureHttp?: boolean;
  }): WorkflowExportDestination {
    const validatedUrl = validateExportWebhookUrl(params.targetUrl, params.allowInsecureHttp ?? false);
    const now = new Date().toISOString();

    return this.sqlite.withImmediateTransaction((db) => {
      const existing = db
        .prepare(`SELECT * FROM workflow_export_destinations WHERE tenant_id = ?`)
        .get(params.tenantId) as Record<string, unknown> | undefined;

      const secret = params.signingSecret?.trim() || (existing ? String(existing.signing_secret) : randomUUID().replace(/-/g, ''));

      if (existing) {
        db.prepare(
          `UPDATE workflow_export_destinations
           SET name = ?, target_url = ?, signing_secret = ?,
               trigger_on_complete = ?, trigger_on_handoff = ?, enabled = ?, updated_at = ?
           WHERE tenant_id = ?`
        ).run(
          params.name.trim() || 'ERP Webhook',
          validatedUrl,
          secret,
          params.triggerOnComplete ? 1 : 0,
          params.triggerOnHandoff ? 1 : 0,
          params.enabled ? 1 : 0,
          now,
          params.tenantId
        );
      } else {
        db.prepare(
          `INSERT INTO workflow_export_destinations (
            id, tenant_id, name, target_url, signing_secret,
            trigger_on_complete, trigger_on_handoff, enabled, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          randomUUID(),
          params.tenantId,
          params.name.trim() || 'ERP Webhook',
          validatedUrl,
          secret,
          params.triggerOnComplete ? 1 : 0,
          params.triggerOnHandoff ? 1 : 0,
          params.enabled ? 1 : 0,
          now,
          now
        );
      }

      const row = db
        .prepare(`SELECT * FROM workflow_export_destinations WHERE tenant_id = ?`)
        .get(params.tenantId) as Record<string, unknown>;
      return mapDestination(row);
    });
  }

  enqueueDelivery(params: {
    tenantId: string;
    conversationId: string;
    eventType: WorkflowExportDelivery['eventType'];
    idempotencyKey?: string;
    force?: boolean;
  }): WorkflowExportDelivery | null {
    const dest = this.getDestination(params.tenantId);
    if (!dest || (!dest.enabled && !params.force)) {
      return null;
    }
    if (!params.force) {
      if (params.eventType === 'workflow.completed' && !dest.triggerOnComplete) return null;
      if (params.eventType === 'workflow.handoff' && !dest.triggerOnHandoff) return null;
    }

    const record = this.buildExportRecord(params.tenantId, params.conversationId);
    const idempotencyKey =
      params.idempotencyKey ??
      `${params.eventType}:${record.workflow.instance_id}:rev${record.workflow.revision}`;
    const now = new Date().toISOString();
    const id = randomUUID();
    const payloadJson = JSON.stringify({
      event: params.eventType,
      idempotency_key: idempotencyKey,
      data: record
    });

    return this.sqlite.withImmediateTransaction((db) => {
      const existing = db
        .prepare(`SELECT * FROM workflow_export_deliveries WHERE tenant_id = ? AND idempotency_key = ?`)
        .get(params.tenantId, idempotencyKey) as Record<string, unknown> | undefined;
      if (existing) {
        return mapDelivery(existing);
      }

      db.prepare(
        `INSERT INTO workflow_export_deliveries (
          id, tenant_id, destination_id, conversation_id, workflow_instance_id,
          event_type, idempotency_key, payload_json, state, attempts,
          next_attempt_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 0, ?, ?)`
      ).run(
        id,
        params.tenantId,
        dest.id,
        params.conversationId,
        record.workflow.instance_id,
        params.eventType,
        idempotencyKey,
        payloadJson,
        now,
        now
      );

      const row = db
        .prepare(`SELECT * FROM workflow_export_deliveries WHERE id = ?`)
        .get(id) as Record<string, unknown>;
      return mapDelivery(row);
    });
  }

  listDeliveries(tenantId: string, limit = 50): WorkflowExportDelivery[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT * FROM workflow_export_deliveries
         WHERE tenant_id = ?
         ORDER BY created_at DESC
         LIMIT ?`
      )
      .all(tenantId, Math.min(Math.max(limit, 1), 200)) as Array<Record<string, unknown>>;
    return rows.map(mapDelivery);
  }

  /** Dispatches one pending export webhook delivery with HMAC-SHA256 signature and bounded retries. */
  async dispatchNextPending(
    http: typeof fetch = fetch,
    options: { allowInsecureHttp?: boolean; maxAttempts?: number } = {}
  ): Promise<boolean> {
    const now = new Date().toISOString();
    const row = this.sqlite.db
      .prepare(
        `SELECT * FROM workflow_export_deliveries
         WHERE state = 'PENDING' AND next_attempt_at <= ?
         ORDER BY created_at ASC LIMIT 1`
      )
      .get(now) as Record<string, unknown> | undefined;

    if (!row) return false;
    const delivery = mapDelivery(row);
    const dest = this.getDestinationWithSecret(delivery.tenantId);
    const maxAttempts = options.maxAttempts ?? 4;

    if (!dest) {
      this.sqlite.db
        .prepare(
          `UPDATE workflow_export_deliveries
           SET state = 'FAILED', attempts = attempts + 1, last_error = 'DESTINATION_REMOVED'
           WHERE id = ?`
        )
        .run(delivery.id);
      return true;
    }

    try {
      validateExportWebhookUrl(dest.targetUrl, options.allowInsecureHttp ?? false);
      const signature = createHmac('sha256', dest.signingSecret)
        .update(delivery.payloadJson)
        .digest('hex');

      const res = await http(dest.targetUrl, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
        headers: {
          'content-type': 'application/json',
          'x-maia-event': delivery.eventType,
          'x-maia-delivery-id': delivery.id,
          'x-maia-idempotency-key': delivery.idempotencyKey,
          'x-maia-signature-256': `sha256=${signature}`
        },
        body: delivery.payloadJson
      });

      const finishedAt = new Date().toISOString();
      if (res.ok) {
        this.sqlite.withImmediateTransaction((db) => {
          db.prepare(
            `UPDATE workflow_export_deliveries
             SET state = 'DELIVERED', attempts = attempts + 1, http_status = ?,
                 last_error = NULL, delivered_at = ?
             WHERE id = ?`
          ).run(res.status, finishedAt, delivery.id);
          db.prepare(
            `UPDATE workflow_instances SET exported_at = ? WHERE tenant_id = ? AND id = ?`
          ).run(finishedAt, delivery.tenantId, delivery.workflowInstanceId);
        });
      } else {
        const nextAttempts = delivery.attempts + 1;
        const retryable = res.status >= 500 || res.status === 429;
        const finalState = retryable && nextAttempts < maxAttempts ? 'PENDING' : 'FAILED';
        const nextAt = new Date(Date.now() + Math.min(60_000, 2000 * 2 ** nextAttempts)).toISOString();
        this.sqlite.db
          .prepare(
            `UPDATE workflow_export_deliveries
             SET state = ?, attempts = ?, http_status = ?, last_error = ?, next_attempt_at = ?
             WHERE id = ?`
          )
          .run(finalState, nextAttempts, res.status, `HTTP_${res.status}`, nextAt, delivery.id);
      }
    } catch (err) {
      const nextAttempts = delivery.attempts + 1;
      const finalState = nextAttempts < maxAttempts ? 'PENDING' : 'FAILED';
      const nextAt = new Date(Date.now() + Math.min(60_000, 2000 * 2 ** nextAttempts)).toISOString();
      this.sqlite.db
        .prepare(
          `UPDATE workflow_export_deliveries
           SET state = ?, attempts = ?, last_error = ?, next_attempt_at = ?
           WHERE id = ?`
        )
        .run(
          finalState,
          nextAttempts,
          err instanceof Error ? err.message.slice(0, 200) : 'NETWORK_ERROR',
          nextAt,
          delivery.id
        );
    }

    return true;
  }
}

function mapCanonicalRecord(tenantId: string, row: Record<string, unknown>): CanonicalWorkflowExportRecord {
  return {
    schema_version: 'maia-connect.workflow-export.v1',
    tenant_id: tenantId,
    tenant_slug: String(row.tenant_slug),
    conversation_id: String(row.conversation_id),
    conversation_state: String(row.conversation_state),
    department: row.department ? String(row.department) : null,
    assigned_user_email: row.assigned_user_email ? String(row.assigned_user_email) : null,
    contact: {
      id: String(row.contact_id),
      name: row.contact_name ? String(row.contact_name) : null,
      identity_type: row.identity_type ? String(row.identity_type) : null,
      identity_value: row.identity_value ? String(row.identity_value) : null
    },
    workflow: {
      definition_id: String(row.definition_id),
      name: String(row.workflow_name),
      version: Number(row.definition_version),
      instance_id: String(row.instance_id),
      state: row.workflow_state as 'COLLECTING' | 'COMPLETED' | 'HANDOFF',
      revision: Number(row.revision),
      schema_fields: JSON.parse(String(row.schema_fields_json)) as WorkflowFieldDefinition[]
    },
    collected_data: JSON.parse(String(row.collected_fields_json)) as Record<string, string | number | null>,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    exported_at: row.exported_at ? String(row.exported_at) : null
  };
}

function mapDestination(row: Record<string, unknown>): WorkflowExportDestination {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    name: String(row.name),
    targetUrl: String(row.target_url),
    hasSigningSecret: Boolean(row.signing_secret),
    triggerOnComplete: Boolean(row.trigger_on_complete),
    triggerOnHandoff: Boolean(row.trigger_on_handoff),
    enabled: Boolean(row.enabled),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

function mapDelivery(row: Record<string, unknown>): WorkflowExportDelivery {
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    destinationId: row.destination_id ? String(row.destination_id) : null,
    conversationId: String(row.conversation_id),
    workflowInstanceId: String(row.workflow_instance_id),
    eventType: row.event_type as WorkflowExportDelivery['eventType'],
    idempotencyKey: String(row.idempotency_key),
    payloadJson: String(row.payload_json),
    state: row.state as WorkflowExportDelivery['state'],
    attempts: Number(row.attempts),
    httpStatus: row.http_status === null || row.http_status === undefined ? null : Number(row.http_status),
    lastError: row.last_error ? String(row.last_error) : null,
    nextAttemptAt: String(row.next_attempt_at),
    createdAt: String(row.created_at),
    deliveredAt: row.delivered_at ? String(row.delivered_at) : null
  };
}
