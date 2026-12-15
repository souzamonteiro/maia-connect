import type { FastifyInstance, FastifyRequest } from 'fastify';
import { NotFoundError, ValidationError, type PermissionAction } from '@maia/domain';
import type { AuthContext } from '@maia/identity';
import {
  AuditRepository,
  ConversationRepository,
  formatExportsAsCsv,
  WorkflowExportRepository,
  type SqliteDatabase
} from '@maia/persistence';

export interface ExportRoutesOptions {
  sqlite: SqliteDatabase;
  requireAuth: (request: FastifyRequest, action?: PermissionAction) => AuthContext;
  allowInsecureExportWebhook?: boolean;
}

export function registerExportRoutes(app: FastifyInstance, options: ExportRoutesOptions): void {
  const exportRepo = new WorkflowExportRepository(options.sqlite);
  const convRepo = new ConversationRepository(options.sqlite);
  const auditRepo = new AuditRepository(options.sqlite);
  const allowInsecure =
    options.allowInsecureExportWebhook ?? process.env.ALLOW_INSECURE_EXPORT_WEBHOOK === 'true';

  // Pull batch export of collected workflow data in canonical JSON or dynamic CSV (for any ERP/CRM import)
  app.get('/v1/workflows/exports', async (request, reply) => {
    const ctx = options.requireAuth(request, 'workflow:export');
    const q = request.query as {
      format?: string;
      state?: string;
      workflow_name?: string;
      only_unexported?: string;
      mark_exported?: string;
      limit?: string;
    };

    const format = (q.format ?? 'json').toLowerCase();
    if (format !== 'json' && format !== 'csv') {
      throw new ValidationError('format must be json or csv', 'INVALID_EXPORT_FORMAT');
    }
    if (q.state && !['COLLECTING', 'COMPLETED', 'HANDOFF'].includes(q.state)) {
      throw new ValidationError('state must be COLLECTING, COMPLETED, or HANDOFF');
    }

    const limit = q.limit ? Number(q.limit) : 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) {
      throw new ValidationError('limit must be between 1 and 1000');
    }

    const items = exportRepo.listExportRecords({
      tenantId: ctx.tenantId,
      ...(q.state ? { state: q.state as 'COLLECTING' | 'COMPLETED' | 'HANDOFF' } : {}),
      ...(q.workflow_name ? { workflowName: q.workflow_name.trim() } : {}),
      onlyUnexported: q.only_unexported === 'true',
      limit
    });

    if (q.mark_exported === 'true' && items.length > 0) {
      const exportedAt = exportRepo.markInstancesExported(
        ctx.tenantId,
        items.map((i) => i.conversation_id)
      );
      for (const item of items) {
        item.exported_at = exportedAt;
      }
    }

    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'workflow:export_batch',
      resourceType: 'workflow_export',
      resourceId: ctx.tenantId,
      result: 'success',
      correlationId: request.correlationId,
      metadata: { format, count: items.length, marked: q.mark_exported === 'true' }
    });

    if (format === 'csv') {
      const csv = formatExportsAsCsv(items);
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', 'attachment; filename="maia-connect-workflows.csv"')
        .header('cache-control', 'no-store')
        .send(csv);
    }

    return {
      schema_version: 'maia-connect.workflow-export.v1',
      count: items.length,
      items
    };
  });

  // Export single conversation's collected workflow data (JSON or CSV)
  app.get('/v1/conversations/:id/export', async (request, reply) => {
    const ctx = options.requireAuth(request, 'workflow:export');
    const params = request.params as { id: string };
    const q = request.query as { format?: string; mark_exported?: string };
    const format = (q.format ?? 'json').toLowerCase();
    if (format !== 'json' && format !== 'csv') {
      throw new ValidationError('format must be json or csv', 'INVALID_EXPORT_FORMAT');
    }

    convRepo.getById(ctx.tenantId, params.id);
    const record = exportRepo.buildExportRecord(ctx.tenantId, params.id);
    if (q.mark_exported === 'true') {
      record.exported_at = exportRepo.markInstancesExported(ctx.tenantId, [params.id]);
    }

    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'workflow:export_single',
      resourceType: 'conversation',
      resourceId: params.id,
      result: 'success',
      correlationId: request.correlationId,
      metadata: { format, workflow: record.workflow.name, revision: record.workflow.revision }
    });

    if (format === 'csv') {
      const csv = formatExportsAsCsv([record]);
      return reply
        .header('content-type', 'text/csv; charset=utf-8')
        .header('content-disposition', `attachment; filename="conversation-${params.id.slice(0, 8)}.csv"`)
        .header('cache-control', 'no-store')
        .send(csv);
    }

    return { item: record };
  });

  // Manual push of collected data to configured company ERP/CRM webhook
  app.post('/v1/conversations/:id/export/push', async (request, reply) => {
    const ctx = options.requireAuth(request, 'workflow:export');
    const params = request.params as { id: string };
    convRepo.getById(ctx.tenantId, params.id);

    const dest = exportRepo.getDestination(ctx.tenantId);
    if (!dest) {
      throw new NotFoundError('No ERP export webhook destination configured for this tenant', 'EXPORT_DESTINATION_NOT_FOUND');
    }

    const delivery = exportRepo.enqueueDelivery({
      tenantId: ctx.tenantId,
      conversationId: params.id,
      eventType: 'workflow.manual_export',
      idempotencyKey: `manual:${params.id}:${Date.now()}`,
      force: true
    });

    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'workflow:export_push',
      resourceType: 'conversation',
      resourceId: params.id,
      result: 'success',
      correlationId: request.correlationId,
      metadata: { deliveryId: delivery?.id ?? null }
    });

    return reply.status(202).send({ delivery });
  });

  // Admin: configure ERP/CRM webhook destination
  app.get('/v1/admin/export-destination', async (request) => {
    const ctx = options.requireAuth(request, 'workflow:manage');
    return {
      destination: exportRepo.getDestination(ctx.tenantId),
      deliveries: exportRepo.listDeliveries(ctx.tenantId, 30)
    };
  });

  app.put('/v1/admin/export-destination', async (request) => {
    const ctx = options.requireAuth(request, 'workflow:manage');
    const body = request.body as {
      name?: string;
      target_url?: string;
      signing_secret?: string;
      trigger_on_complete?: boolean;
      trigger_on_handoff?: boolean;
      enabled?: boolean;
    } | null;

    if (typeof body?.target_url !== 'string' || !body.target_url.trim()) {
      throw new ValidationError('target_url is required');
    }

    const updated = exportRepo.upsertDestination({
      tenantId: ctx.tenantId,
      name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : 'ERP Webhook',
      targetUrl: body.target_url.trim(),
      ...(typeof body.signing_secret === 'string' && body.signing_secret.trim()
        ? { signingSecret: body.signing_secret.trim() }
        : {}),
      triggerOnComplete: body.trigger_on_complete !== false,
      triggerOnHandoff: body.trigger_on_handoff === true,
      enabled: body.enabled !== false,
      allowInsecureHttp: allowInsecure
    });

    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'workflow:configure_export_destination',
      resourceType: 'workflow_export_destination',
      resourceId: updated.id,
      result: 'success',
      correlationId: request.correlationId,
      metadata: { enabled: updated.enabled, triggerOnComplete: updated.triggerOnComplete }
    });

    return { destination: updated };
  });

  app.get('/v1/admin/export-deliveries', async (request) => {
    const ctx = options.requireAuth(request, 'workflow:manage');
    return { items: exportRepo.listDeliveries(ctx.tenantId, 50) };
  });
}
