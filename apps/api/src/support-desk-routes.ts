import type { DatabaseSync } from 'node:sqlite';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  hasPermission,
  ValidationError,
  type Locale,
  type PermissionAction,
  type Role,
  type WorkflowFieldDefinition,
  type WorkflowStageDefinition
} from '@maia/domain';
import type { AuthContext, IdentityService } from '@maia/identity';
import {
  AuditRepository,
  ConversationRepository,
  DepartmentRepository,
  InternalNoteRepository,
  SupportDeskRepository,
  WorkflowRepository,
  type SqliteDatabase
} from '@maia/persistence';
import type { RealtimeHub } from './realtime.js';

export interface RegisterSupportDeskOptions {
  sqlite: SqliteDatabase;
  identity: IdentityService;
  realtime: RealtimeHub;
  requireAuth: (request: FastifyRequest, action?: PermissionAction) => AuthContext;
  requireIdempotencyKey: (request: FastifyRequest) => string;
  executeIdempotent: <T>(
    ctx: AuthContext,
    scope: string,
    key: string,
    expectedEpoch: number,
    reply: FastifyReply,
    fn: (db: DatabaseSync) => { statusCode: number; body: T }
  ) => FastifyReply;
}

const VALID_ROLES: readonly Role[] = ['attendant', 'supervisor', 'admin', 'auditor'];
const VALID_LOCALES: readonly Locale[] = ['pt-BR', 'en'];

export function registerSupportDeskRoutes(
  app: FastifyInstance,
  options: RegisterSupportDeskOptions
): void {
  const auditRepo = new AuditRepository(options.sqlite);
  const convRepo = new ConversationRepository(options.sqlite);
  const deptRepo = new DepartmentRepository(options.sqlite);
  const noteRepo = new InternalNoteRepository(options.sqlite);
  const deskRepo = new SupportDeskRepository(options.sqlite);
  const workflowRepo = new WorkflowRepository(options.sqlite);

  // User locale preference
  app.patch('/v1/auth/locale', async (request) => {
    const ctx = options.requireAuth(request);
    const body = request.body as { locale?: string } | null;
    if (!body?.locale || !VALID_LOCALES.includes(body.locale as Locale)) {
      throw new ValidationError('locale must be pt-BR or en');
    }
    options.identity.updateUserLocale(ctx.userId, body.locale as Locale);
    return { locale: body.locale };
  });

  // Departments
  app.get('/v1/departments', async (request) => {
    const ctx = options.requireAuth(request, 'conversation:read');
    return { items: deptRepo.listByTenant(ctx.tenantId) };
  });

  app.post('/v1/admin/departments', async (request, reply) => {
    const ctx = options.requireAuth(request, 'department:manage');
    const body = request.body as { slug?: string; name?: string; sla_minutes?: number } | null;
    if (typeof body?.slug !== 'string' || typeof body?.name !== 'string') {
      throw new ValidationError('slug and name are required');
    }
    const created = deptRepo.create({
      tenantId: ctx.tenantId,
      slug: body.slug,
      name: body.name,
      ...(body.sla_minutes !== undefined ? { slaMinutes: body.sla_minutes } : {})
    });
    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'department:create',
      resourceType: 'department',
      resourceId: created.id,
      result: 'success',
      correlationId: request.correlationId,
      metadata: { slug: created.slug, slaMinutes: created.slaMinutes }
    });
    return reply.status(201).send(created);
  });

  // Internal notes (NEVER sent externally to WhatsApp)
  app.get('/v1/conversations/:id/notes', async (request) => {
    const ctx = options.requireAuth(request, 'note:read');
    const params = request.params as { id: string };
    return { items: noteRepo.listByConversation(ctx.tenantId, params.id) };
  });

  app.post('/v1/conversations/:id/notes', async (request, reply) => {
    const ctx = options.requireAuth(request, 'note:write');
    const params = request.params as { id: string };
    const body = request.body as { body?: string } | null;
    if (typeof body?.body !== 'string' || body.body.trim().length === 0) {
      throw new ValidationError('body is required');
    }
    const created = noteRepo.create({
      tenantId: ctx.tenantId,
      conversationId: params.id,
      authorUserId: ctx.userId,
      body: body.body
    });
    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'note:create',
      resourceType: 'internal_note',
      resourceId: created.id,
      result: 'success',
      correlationId: request.correlationId,
      metadata: { conversationId: params.id }
    });
    options.realtime.publish(ctx.tenantId, {
      type: 'note.created',
      conversationId: params.id
    });
    return reply.status(201).send(created);
  });

  // Transfer department or reassign operator
  app.post('/v1/conversations/:id/transfer', async (request, reply) => {
    const ctx = options.requireAuth(request, 'conversation:transfer');
    const key = options.requireIdempotencyKey(request);
    const params = request.params as { id: string };
    const body = request.body as {
      expected_epoch?: number;
      department?: string | null;
      assign_user_id?: string | null;
    } | null;

    if (typeof body?.expected_epoch !== 'number') {
      throw new ValidationError('expected_epoch is required');
    }
    if (body.department === undefined && body.assign_user_id === undefined) {
      throw new ValidationError('department or assign_user_id is required');
    }

    const canReassignOthers = hasPermission(ctx.role, 'conversation:reassign');
    return options.executeIdempotent(ctx, `transfer:${params.id}`, key, body.expected_epoch, reply, (db) => {
      const updated = deskRepo.transferConversation(
        {
          tenantId: ctx.tenantId,
          conversationId: params.id,
          expectedEpoch: body.expected_epoch!,
          actorUserId: ctx.userId,
          canReassignOthers,
          ...(body.department !== undefined ? { toDepartment: body.department } : {}),
          ...(body.assign_user_id !== undefined ? { assignToUserId: body.assign_user_id } : {})
        },
        db
      );
      auditRepo.append(
        {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'conversation:transfer',
          resourceType: 'conversation',
          resourceId: params.id,
          result: 'success',
          correlationId: request.correlationId,
          metadata: {
            epoch: updated.epoch,
            department: updated.department,
            assignedUserId: updated.assignedUserId
          }
        },
        db
      );
      options.realtime.publish(ctx.tenantId, {
        type: 'conversation.updated',
        conversationId: params.id,
        epoch: updated.epoch
      });
      return { statusCode: 200, body: updated };
    });
  });

  // Reopen closed conversation to QUEUED
  app.post('/v1/conversations/:id/reopen', async (request, reply) => {
    const ctx = options.requireAuth(request, 'conversation:reopen');
    const key = options.requireIdempotencyKey(request);
    const params = request.params as { id: string };
    const body = request.body as { expected_epoch?: number } | null;
    if (typeof body?.expected_epoch !== 'number') {
      throw new ValidationError('expected_epoch is required');
    }
    return options.executeIdempotent(ctx, `reopen:${params.id}`, key, body.expected_epoch, reply, (db) => {
      const updated = convRepo.transitionState(
        {
          tenantId: ctx.tenantId,
          conversationId: params.id,
          expectedEpoch: body.expected_epoch!,
          actorUserId: ctx.userId,
          toState: 'QUEUED'
        },
        db
      );
      auditRepo.append(
        {
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'conversation:reopen',
          resourceType: 'conversation',
          resourceId: params.id,
          result: 'success',
          correlationId: request.correlationId,
          metadata: { epoch: updated.epoch }
        },
        db
      );
      options.realtime.publish(ctx.tenantId, {
        type: 'conversation.updated',
        conversationId: params.id,
        epoch: updated.epoch
      });
      return { statusCode: 200, body: updated };
    });
  });

  // Operator-editable workflow/order record on a conversation
  app.patch('/v1/conversations/:id/workflow', async (request) => {
    const ctx = options.requireAuth(request, 'workflow:edit');
    const params = request.params as { id: string };
    const body = request.body as {
      fields?: Record<string, string | number | null>;
      state?: 'COLLECTING' | 'COMPLETED' | 'HANDOFF';
    } | null;

    if (!body?.fields || typeof body.fields !== 'object' || Array.isArray(body.fields)) {
      throw new ValidationError('fields object is required');
    }
    if (body.state !== undefined && !['COLLECTING', 'COMPLETED', 'HANDOFF'].includes(body.state)) {
      throw new ValidationError('state must be COLLECTING, COMPLETED, or HANDOFF');
    }

    convRepo.getById(ctx.tenantId, params.id);
    const updated = workflowRepo.replaceFieldsByOperator({
      tenantId: ctx.tenantId,
      conversationId: params.id,
      fields: body.fields,
      ...(body.state ? { nextState: body.state } : {})
    });
    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'workflow:edit_fields',
      resourceType: 'workflow_instance',
      resourceId: updated.id,
      result: 'success',
      correlationId: request.correlationId,
      metadata: { conversationId: params.id, revision: updated.revision }
    });
    options.realtime.publish(ctx.tenantId, {
      type: 'workflow.updated',
      conversationId: params.id
    });
    return { item: updated };
  });

  // Metrics (supervisor, admin, auditor)
  app.get('/v1/metrics', async (request) => {
    const ctx = options.requireAuth(request, 'metrics:read');
    return deskRepo.getTenantMetrics(ctx.tenantId);
  });

  // Admin: tenant members / operators
  app.get('/v1/admin/users', async (request) => {
    const ctx = options.requireAuth(request, 'user:read');
    return { items: options.identity.listTenantMembers(ctx.tenantId) };
  });

  app.post('/v1/admin/users', async (request, reply) => {
    const ctx = options.requireAuth(request, 'user:manage');
    const body = request.body as {
      email?: string;
      display_name?: string;
      password?: string;
      role?: Role;
      department?: string | null;
    } | null;

    if (
      typeof body?.email !== 'string' ||
      !body.email.includes('@') ||
      typeof body?.display_name !== 'string' ||
      body.display_name.trim().length < 2 ||
      typeof body?.password !== 'string' ||
      body.password.length < 10 ||
      !body.role ||
      !VALID_ROLES.includes(body.role)
    ) {
      throw new ValidationError('Valid email, display_name (>=2), password (>=10 characters), and role are required');
    }

    const user = await options.identity.createUser({
      email: body.email,
      displayName: body.display_name.trim(),
      password: body.password
    });
    const membership = options.identity.addMembership({
      tenantId: ctx.tenantId,
      userId: user.id,
      role: body.role,
      department: body.department?.trim().toLowerCase() || null
    });
    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'user:create',
      resourceType: 'user',
      resourceId: user.id,
      result: 'success',
      correlationId: request.correlationId,
      metadata: { role: membership.role, department: membership.department }
    });
    return reply.status(201).send({
      userId: user.id,
      email: user.email,
      displayName: user.displayName,
      role: membership.role,
      department: membership.department,
      active: true,
      createdAt: membership.createdAt
    });
  });

  app.patch('/v1/admin/users/:userId', async (request) => {
    const ctx = options.requireAuth(request, 'user:manage');
    const params = request.params as { userId: string };
    const body = request.body as {
      role?: Role;
      department?: string | null;
      active?: boolean;
    } | null;

    if (body?.role !== undefined && !VALID_ROLES.includes(body.role)) {
      throw new ValidationError('Invalid role');
    }
    const updated = options.identity.updateTenantMember({
      tenantId: ctx.tenantId,
      userId: params.userId,
      ...(body?.role !== undefined ? { role: body.role } : {}),
      ...(body?.department !== undefined
        ? { department: body.department ? body.department.trim().toLowerCase() : null }
        : {}),
      ...(body?.active !== undefined ? { active: Boolean(body.active) } : {})
    });
    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'user:update',
      resourceType: 'user',
      resourceId: params.userId,
      result: 'success',
      correlationId: request.correlationId,
      metadata: { role: updated.role, department: updated.department, active: updated.active }
    });
    return updated;
  });

  // Workflows (generic configurable agent prompt + fields per tenant)
  app.get('/v1/workflows', async (request) => {
    const ctx = options.requireAuth(request, 'conversation:read');
    return {
      active: workflowRepo.getActiveDefinition(ctx.tenantId),
      items: workflowRepo.listDefinitions(ctx.tenantId)
    };
  });

  app.post('/v1/admin/workflows', async (request, reply) => {
    const ctx = options.requireAuth(request, 'workflow:manage');
    const body = request.body as {
      name?: string;
      system_prompt?: string;
      fields?: WorkflowFieldDefinition[];
      stages?: WorkflowStageDefinition[];
      completion_message?: string | null;
      target_department?: string | null;
      handoff_department?: string | null;
      export_on_complete?: boolean;
    } | null;

    if (
      typeof body?.name !== 'string' ||
      !/^[a-z0-9_-]{2,64}$/.test(body.name.trim()) ||
      typeof body?.system_prompt !== 'string' ||
      body.system_prompt.trim().length < 10 ||
      !Array.isArray(body.fields)
    ) {
      throw new ValidationError('Valid workflow name, system_prompt (>=10 chars), and fields array are required');
    }

    const sanitizedFields: WorkflowFieldDefinition[] = [];
    const seenKeys = new Set<string>();
    for (const f of body.fields) {
      if (
        !f ||
        typeof f.key !== 'string' ||
        !/^[a-z][a-z0-9_]{1,40}$/.test(f.key) ||
        seenKeys.has(f.key) ||
        typeof f.label !== 'string' ||
        !f.label.trim() ||
        (f.type !== 'string' && f.type !== 'integer')
      ) {
        throw new ValidationError('Each field requires a unique key, label, and type (string|integer)');
      }
      seenKeys.add(f.key);
      sanitizedFields.push({
        key: f.key,
        label: f.label.trim(),
        type: f.type,
        required: Boolean(f.required)
      });
    }

    const sanitizedStages: WorkflowStageDefinition[] = [];
    if (Array.isArray(body.stages)) {
      const seenStages = new Set<string>();
      for (const s of body.stages) {
        if (
          !s ||
          typeof s.key !== 'string' ||
          !/^[a-z][a-z0-9_-]{1,40}$/.test(s.key.trim()) ||
          seenStages.has(s.key.trim()) ||
          typeof s.title !== 'string' ||
          !s.title.trim() ||
          typeof s.instructions !== 'string' ||
          !s.instructions.trim()
        ) {
          throw new ValidationError('Each workflow stage requires unique key, title, and instructions');
        }
        const stageFields = Array.isArray(s.fields)
          ? s.fields.filter((fk): fk is string => typeof fk === 'string' && seenKeys.has(fk))
          : [];
        seenStages.add(s.key.trim());
        sanitizedStages.push({
          key: s.key.trim(),
          title: s.title.trim(),
          instructions: s.instructions.trim(),
          fields: stageFields
        });
      }
    }

    const existing = workflowRepo.listDefinitions(ctx.tenantId);
    const sameNameMax = existing
      .filter((d) => d.name === body.name!.trim())
      .reduce((max, d) => Math.max(max, d.version), 0);

    const created = workflowRepo.createDefinition({
      tenantId: ctx.tenantId,
      name: body.name.trim(),
      version: sameNameMax + 1,
      systemPrompt: body.system_prompt.trim(),
      fields: sanitizedFields,
      stages: sanitizedStages,
      completionMessage:
        typeof body.completion_message === 'string' && body.completion_message.trim()
          ? body.completion_message.trim()
          : null,
      targetDepartment:
        typeof body.target_department === 'string' && body.target_department.trim()
          ? body.target_department.trim().toLowerCase()
          : null,
      handoffDepartment:
        typeof body.handoff_department === 'string' && body.handoff_department.trim()
          ? body.handoff_department.trim().toLowerCase()
          : null,
      exportOnComplete: body.export_on_complete !== false
    });

    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'workflow:create_definition',
      resourceType: 'workflow_definition',
      resourceId: created.id,
      result: 'success',
      correlationId: request.correlationId,
      metadata: {
        name: created.name,
        version: created.version,
        fieldCount: created.fields.length,
        stageCount: created.stages.length,
        targetDepartment: created.targetDepartment
      }
    });

    return reply.status(201).send(created);
  });
}
