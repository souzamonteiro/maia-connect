import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { createProblemDetails } from '@maia/contracts';
import {
  ConflictError,
  DomainError,
  UnauthorizedError,
  ValidationError,
  type ConversationState,
  type PermissionAction
} from '@maia/domain';
import { IdentityService, type AuthContext } from '@maia/identity';
import { createLogger } from '@maia/observability';
import {
  AuditRepository,
  ChannelRepository,
  ConversationRepository,
  InboxOutboxRepository,
  SupportDeskRepository,
  WorkflowRepository,
  type SqliteDatabase
} from '@maia/persistence';
import { LocalSimulatorService } from '@maia/simulator';

const WEB_PUBLIC_DIR = new URL('../../web/public/', import.meta.url);
const WEB_INDEX_HTML = readFileSync(new URL('index.html', WEB_PUBLIC_DIR), 'utf8');
const WEB_STYLES_CSS = readFileSync(new URL('styles.css', WEB_PUBLIC_DIR), 'utf8');
const WEB_APP_JS = readFileSync(new URL('app.js', WEB_PUBLIC_DIR), 'utf8');
const WEB_I18N_JS = readFileSync(new URL('i18n.js', WEB_PUBLIC_DIR), 'utf8');

import { registerWhatsAppWebhook, type WhatsAppWebhookCredentials } from './whatsapp-webhook.js';

import { twilioConfig } from '@maia/twilio';
import {
  resolveMetaWhatsAppConfig,
  type MetaCloudApiEmulator,
  type MetaWhatsAppConfig
} from '@maia/whatsapp';
import { ClamAvScanner, MediaPipelineService } from '@maia/media';
import type { MaiaRagClient } from '@maia/rag';
import { registerExportRoutes } from './export-routes.js';
import { registerMediaRoutes } from './media-routes.js';
import { registerRagRoutes, type CopilotLlm } from './rag-routes.js';
import { RealtimeHub } from './realtime.js';
import { registerSupportDeskRoutes } from './support-desk-routes.js';
import { registerTwilioWebhook } from './twilio-webhook.js';
import { registerWhatsAppEmulatorRoutes } from './whatsapp-emulator-routes.js';

export const SESSION_COOKIE_NAME = 'maia_session';

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthContext;
    correlationId: string;
  }
}

export type AppWhatsAppMode = 'simulator' | 'whatsapp' | 'whatsapp_simulator' | 'twilio';

export interface BuildAppOptions {
  sqlite: SqliteDatabase;
  whatsappMode?: AppWhatsAppMode;
  twilio?: ReturnType<typeof twilioConfig>;
  cookieSecure?: boolean;
  whatsappWebhook?: WhatsAppWebhookCredentials;
  metaWhatsApp?: MetaWhatsAppConfig;
  metaEmulator?: MetaCloudApiEmulator;
  ragClient?: MaiaRagClient;
  copilotLlm?: CopilotLlm;
  mediaService?: MediaPipelineService;
  allowInsecureExportWebhook?: boolean;
  rateLimitMax?: number;
  trustProxy?: boolean | string;
  sessionTtlSeconds?: number;
}

export async function buildApp(options: BuildAppOptions) {
  const logger = createLogger('maia-api');
  const app = Fastify({
    loggerInstance: logger,
    trustProxy: options.trustProxy ?? false,
    disableRequestLogging: true,
  });

  const whatsappMode = options.whatsappMode ?? 'simulator';
  const cookieSecure = options.cookieSecure ?? false;

  const identity = new IdentityService(options.sqlite, options.sessionTtlSeconds ?? 28800);
  const auditRepo = new AuditRepository(options.sqlite);
  const channelRepo = new ChannelRepository(options.sqlite);
  const convRepo = new ConversationRepository(options.sqlite);
  const deskRepo = new SupportDeskRepository(options.sqlite);
  const inboxOutboxRepo = new InboxOutboxRepository(options.sqlite);
  const workflowRepo = new WorkflowRepository(options.sqlite);
  const simulator = new LocalSimulatorService(options.sqlite);
  const realtime = new RealtimeHub(options.sqlite);
  realtime.start();

  app.addHook('onClose', async () => {
    realtime.stop();
  });

  await app.register(cookie);
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        connectSrc: ["'self'", 'ws:', 'wss:'],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:']
      }
    }
  });
  await app.register(rateLimit, { max: options.rateLimitMax ?? 400, timeWindow: '1 minute' });
  await app.register(websocket);

  app.addHook('onRequest', async (request) => {
    const headerVal = request.headers['x-correlation-id'];
    request.correlationId =
      typeof headerVal === 'string' && headerVal.length > 0 ? headerVal : randomUUID();
  });

  app.addHook('onResponse', async (request, reply) => {
    request.log.info({
      method: request.method,
      route: request.routeOptions?.url,
      statusCode: reply.statusCode,
      responseTime: reply.elapsedTime
    }, 'Request completed');
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof DomainError) {
      const problem = createProblemDetails({
        status: error.statusCode,
        title: error.name,
        detail: error.message,
        code: error.code,
        instance: request.url.split('?', 1)[0] ?? request.url,
        correlationId: request.correlationId
      });
      return reply.status(error.statusCode).type('application/problem+json').send(problem);
    }

    const fastifyErr = error as { statusCode?: number; message?: string };
    const status = fastifyErr.statusCode && fastifyErr.statusCode >= 400 ? fastifyErr.statusCode : 500;
    if (status >= 500) {
      request.log.error({ errorName: error instanceof Error ? error.name : 'Error', status }, 'Unhandled error');
    }
    const problem = createProblemDetails({
      status,
      title: status >= 500 ? 'Internal Server Error' : 'Bad Request',
      detail: status >= 500 ? 'An unexpected error occurred' : (fastifyErr.message ?? 'Invalid request'),
      code: status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST',
      instance: request.url.split('?', 1)[0] ?? request.url,
      correlationId: request.correlationId
    });
    return reply.status(status).type('application/problem+json').send(problem);
  });

  function requireAuth(request: FastifyRequest, action?: PermissionAction): AuthContext {
    const token = request.cookies[SESSION_COOKIE_NAME];
    if (!token) {
      throw new UnauthorizedError('Authentication required', 'UNAUTHORIZED');
    }
    const ctx = identity.authenticateSession(token);
    request.auth = ctx;
    if (action) {
      try {
        identity.assertPermission(ctx, action);
      } catch (err) {
        auditRepo.append({
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action,
          resourceType: 'rbac',
          resourceId: null,
          result: 'deny',
          correlationId: request.correlationId
        });
        throw err;
      }
    }
    return ctx;
  }

  function requireIdempotencyKey(request: FastifyRequest): string {
    const key = request.headers['idempotency-key'];
    if (typeof key !== 'string' || key.trim().length === 0 || key.length > 128) {
      throw new ValidationError('Idempotency-Key header is required', 'MISSING_IDEMPOTENCY_KEY');
    }
    return key.trim();
  }

  function executeIdempotent<T>(
    ctx: AuthContext,
    scope: string,
    key: string,
    expectedEpoch: number,
    reply: FastifyReply,
    fn: (db: DatabaseSync) => { statusCode: number; body: T }
  ): FastifyReply {
    const actorScope = `user:${ctx.userId}:${scope}`;
    const result = options.sqlite.withImmediateTransaction((db) => {
      const existing = db.prepare(
        `SELECT status_code, response_json FROM idempotency_keys
         WHERE tenant_id = ? AND scope = ? AND idempotency_key = ?`
      ).get(ctx.tenantId, actorScope, key) as
        | { status_code: number; response_json: string }
        | undefined;

      if (existing) {
        const stored = JSON.parse(existing.response_json) as { expectedEpoch: number; body: T };
        if (stored.expectedEpoch !== expectedEpoch) {
          throw new ConflictError('Idempotency key already used for another request', 'IDEMPOTENCY_CONFLICT');
        }
        return { statusCode: existing.status_code, body: stored.body };
      }

      const outcome = fn(db);
      db.prepare(
        `INSERT INTO idempotency_keys (tenant_id, scope, idempotency_key, status_code, response_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(ctx.tenantId, actorScope, key, outcome.statusCode,
        JSON.stringify({ expectedEpoch, body: outcome.body }), new Date().toISOString());
      return outcome;
    });
    return reply.status(result.statusCode).send(result.body);
  }

  function integerQuery(value: string | undefined, fallback: number, minimum: number): number {
    const number = value === undefined ? fallback : Number(value);
    if ((value !== undefined && !/^\d+$/.test(value)) || !Number.isSafeInteger(number) || number < minimum) {
      throw new ValidationError('Query parameter must be an integer in range', 'INVALID_QUERY');
    }
    return number;
  }

  // Health probes
  app.get('/health/live', async () => ({ status: 'ok' }));

  // Support Desk Web UI (apps/web/public) — available in all modes;
  // simulated phone controls are automatically disabled in production whatsapp mode.
  const modeBadge =
    whatsappMode === 'twilio'
      ? 'TWILIO SANDBOX'
      : whatsappMode === 'whatsapp_simulator'
        ? 'SIMULADOR WHATSAPP CLOUD API (sem envio real)'
        : whatsappMode === 'whatsapp'
          ? 'PRODUÇÃO OFICIAL'
          : 'SIMULADOR LOCAL (sem envio real)';
  const renderedHtml = WEB_INDEX_HTML
    .replace('__APP_MODE__', whatsappMode)
    .replace('__MODE_BADGE__', modeBadge);

  app.get('/', async (_request, reply) => reply.type('text/html; charset=utf-8').send(renderedHtml));
  app.get('/styles.css', async (_request, reply) => reply.type('text/css; charset=utf-8').send(WEB_STYLES_CSS));
  app.get('/app.js', async (_request, reply) => reply.type('application/javascript; charset=utf-8').send(WEB_APP_JS));
  app.get('/i18n.js', async (_request, reply) => reply.type('application/javascript; charset=utf-8').send(WEB_I18N_JS));

  app.get('/health/ready', async (_request, reply) => {
    let dbOk = false;
    try {
      dbOk = options.sqlite.ping();
    } catch {
      app.log.warn('SQLite readiness check failed');
    }
    if (!dbOk) {
      return reply.status(503).send({ status: 'unavailable', db: false });
    }
    return { status: 'ok', db: true, mode: whatsappMode };
  });

  // Auth routes
  app.post('/v1/auth/login', async (request, reply) => {
    const body = request.body as { email?: string; password?: string; tenant_slug?: string } | null;
    if (typeof body?.email !== 'string' || !body.email ||
        typeof body.password !== 'string' || !body.password ||
        typeof body.tenant_slug !== 'string' || !body.tenant_slug) {
      throw new ValidationError('email, password, and tenant_slug are required');
    }
    const { rawToken, context, expiresAt } = await identity.login({
      email: body.email,
      password: body.password,
      tenantSlug: body.tenant_slug
    });

    auditRepo.append({
      tenantId: context.tenantId,
      actorUserId: context.userId,
      action: 'auth:login',
      resourceType: 'session',
      resourceId: context.sessionId,
      result: 'success',
      correlationId: request.correlationId
    });

    reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
      httpOnly: true,
      secure: cookieSecure,
      sameSite: 'lax',
      path: '/',
      expires: new Date(expiresAt)
    });

    return {
      user_id: context.userId,
      tenant_id: context.tenantId,
      role: context.role,
      department: context.department,
      email: context.email,
      display_name: context.displayName,
      locale: context.locale
    };
  });

  app.post('/v1/auth/logout', async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE_NAME];
    if (token) {
      try {
        const ctx = identity.authenticateSession(token);
        identity.revokeSession(ctx.sessionId);
        auditRepo.append({
          tenantId: ctx.tenantId,
          actorUserId: ctx.userId,
          action: 'auth:logout',
          resourceType: 'session',
          resourceId: ctx.sessionId,
          result: 'success',
          correlationId: request.correlationId
        });
      } catch (error) {
        if (!(error instanceof UnauthorizedError)) throw error;
        // An invalid or expired session still needs a cleared cookie.
      }
    }
    reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return { ok: true };
  });

  app.get('/v1/auth/me', async (request) => {
    const ctx = requireAuth(request);
    return {
      user_id: ctx.userId,
      tenant_id: ctx.tenantId,
      role: ctx.role,
      department: ctx.department,
      email: ctx.email,
      display_name: ctx.displayName,
      locale: ctx.locale
    };
  });

  // Authenticated WebSocket gateway (T16): tenant derived strictly from session cookie,
  // never broadcasts raw message bodies, clients reconcile via REST cursor.
  app.get('/v1/ws', { websocket: true }, (socket, request) => {
    try {
      const ctx = requireAuth(request, 'conversation:read');
      const unsubscribe = realtime.subscribe(ctx.tenantId, {
        socket,
        userId: ctx.userId,
        sessionId: ctx.sessionId
      });
      socket.on('close', unsubscribe);
      socket.on('error', unsubscribe);
    } catch (err) {
      const code = err instanceof DomainError && err.statusCode === 403 ? 4403 : 4401;
      try {
        socket.close(code, 'Unauthorized');
      } catch {
        // ignore
      }
    }
  });

  // Channels
  app.get('/v1/channels', async (request) => {
    const ctx = requireAuth(request, 'channel:read');
    return { items: channelRepo.listByTenant(ctx.tenantId).map(({ secretRef: _secretRef, ...channel }) => channel) };
  });

  // Conversations
  app.get('/v1/conversations', async (request) => {
    const ctx = requireAuth(request, 'conversation:read');
    const query = request.query as {
      state?: ConversationState;
      queue?: 'mine' | 'waiting' | 'bot' | 'closed' | 'all';
      department?: string;
      search?: string;
      limit?: string;
    };
    if (query.state !== undefined && !['BOT', 'QUEUED', 'HUMAN', 'CLOSED'].includes(query.state)) {
      throw new ValidationError('Invalid conversation state', 'INVALID_QUERY');
    }
    if (query.queue !== undefined && !['mine', 'waiting', 'bot', 'closed', 'all'].includes(query.queue)) {
      throw new ValidationError('Invalid queue filter', 'INVALID_QUERY');
    }
    const limit = integerQuery(query.limit, 50, 1);
    return {
      items: deskRepo.listEnrichedConversations({
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        ...(query.state ? { state: query.state } : {}),
        ...(query.queue ? { queue: query.queue } : {}),
        ...(query.department ? { department: query.department } : {}),
        ...(query.search ? { search: query.search } : {}),
        limit
      })
    };
  });

  app.get('/v1/conversations/:id/messages', async (request) => {
    const ctx = requireAuth(request, 'conversation:read');
    const params = request.params as { id: string };
    const query = request.query as { after?: string };
    const afterSeq = integerQuery(query.after, 0, 0);
    return { items: convRepo.listMessages(ctx.tenantId, params.id, afterSeq) };
  });

  app.get('/v1/conversations/:id/workflow', async (request) => {
    const ctx = requireAuth(request, 'conversation:read');
    const params = request.params as { id: string };
    convRepo.getById(ctx.tenantId, params.id);
    const instance = workflowRepo.getInstanceByConversation(ctx.tenantId, params.id);
    return { item: instance };
  });

  app.post('/v1/conversations/:id/claim', async (request, reply) => {
    const ctx = requireAuth(request, 'conversation:claim');
    const key = requireIdempotencyKey(request);
    const params = request.params as { id: string };
    const body = request.body as { expected_epoch?: number } | null;
    if (typeof body?.expected_epoch !== 'number') {
      throw new ValidationError('expected_epoch is required');
    }
    return executeIdempotent(ctx, `claim:${params.id}`, key, body.expected_epoch, reply, (db) => {
      const updated = convRepo.transitionState({
        tenantId: ctx.tenantId,
        conversationId: params.id,
        expectedEpoch: body.expected_epoch!,
        actorUserId: ctx.userId,
        toState: 'HUMAN',
        assignedUserId: ctx.userId
      }, db);
      auditRepo.append({
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'conversation:claim',
        resourceType: 'conversation',
        resourceId: params.id,
        result: 'success',
        correlationId: request.correlationId,
        metadata: { epoch: updated.epoch }
      }, db);
      realtime.publish(ctx.tenantId, { type: 'conversation.updated', conversationId: params.id, epoch: updated.epoch });
      return { statusCode: 200, body: updated };
    });
  });

  app.post('/v1/conversations/:id/handoff', async (request, reply) => {
    const ctx = requireAuth(request, 'conversation:handoff');
    const key = requireIdempotencyKey(request);
    const params = request.params as { id: string };
    const body = request.body as { expected_epoch?: number } | null;
    if (typeof body?.expected_epoch !== 'number') {
      throw new ValidationError('expected_epoch is required');
    }
    return executeIdempotent(ctx, `handoff:${params.id}`, key, body.expected_epoch, reply, (db) => {
      const updated = convRepo.transitionState({
        tenantId: ctx.tenantId,
        conversationId: params.id,
        expectedEpoch: body.expected_epoch!,
        actorUserId: ctx.userId,
        toState: 'QUEUED'
      }, db);
      auditRepo.append({
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'conversation:handoff',
        resourceType: 'conversation',
        resourceId: params.id,
        result: 'success',
        correlationId: request.correlationId,
        metadata: { epoch: updated.epoch }
      }, db);
      realtime.publish(ctx.tenantId, { type: 'conversation.updated', conversationId: params.id, epoch: updated.epoch });
      return { statusCode: 200, body: updated };
    });
  });

  app.post('/v1/conversations/:id/release', async (request, reply) => {
    const ctx = requireAuth(request, 'conversation:release');
    const key = requireIdempotencyKey(request);
    const params = request.params as { id: string };
    const body = request.body as { expected_epoch?: number } | null;
    if (typeof body?.expected_epoch !== 'number') {
      throw new ValidationError('expected_epoch is required');
    }
    return executeIdempotent(ctx, `release:${params.id}`, key, body.expected_epoch, reply, (db) => {
      const updated = convRepo.transitionState({
        tenantId: ctx.tenantId,
        conversationId: params.id,
        expectedEpoch: body.expected_epoch!,
        actorUserId: ctx.userId,
        toState: 'QUEUED'
      }, db);
      auditRepo.append({
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'conversation:release',
        resourceType: 'conversation',
        resourceId: params.id,
        result: 'success',
        correlationId: request.correlationId,
        metadata: { epoch: updated.epoch }
      }, db);
      realtime.publish(ctx.tenantId, { type: 'conversation.updated', conversationId: params.id, epoch: updated.epoch });
      return { statusCode: 200, body: updated };
    });
  });

  app.post('/v1/conversations/:id/resume', async (request, reply) => {
    const ctx = requireAuth(request, 'conversation:resume_bot');
    const key = requireIdempotencyKey(request);
    const params = request.params as { id: string };
    const body = request.body as { expected_epoch?: number } | null;
    if (typeof body?.expected_epoch !== 'number') {
      throw new ValidationError('expected_epoch is required');
    }
    return executeIdempotent(ctx, `resume:${params.id}`, key, body.expected_epoch, reply, (db) => {
      const updated = convRepo.transitionState({
        tenantId: ctx.tenantId,
        conversationId: params.id,
        expectedEpoch: body.expected_epoch!,
        actorUserId: ctx.userId,
        toState: 'BOT'
      }, db);
      auditRepo.append({
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'conversation:resume_bot',
        resourceType: 'conversation',
        resourceId: params.id,
        result: 'success',
        correlationId: request.correlationId,
        metadata: { epoch: updated.epoch }
      }, db);
      realtime.publish(ctx.tenantId, { type: 'conversation.updated', conversationId: params.id, epoch: updated.epoch });
      return { statusCode: 200, body: updated };
    });
  });

  app.post('/v1/conversations/:id/close', async (request, reply) => {
    const ctx = requireAuth(request, 'conversation:close');
    const key = requireIdempotencyKey(request);
    const params = request.params as { id: string };
    const body = request.body as { expected_epoch?: number } | null;
    if (typeof body?.expected_epoch !== 'number') {
      throw new ValidationError('expected_epoch is required');
    }
    return executeIdempotent(ctx, `close:${params.id}`, key, body.expected_epoch, reply, (db) => {
      const updated = convRepo.transitionState({
        tenantId: ctx.tenantId,
        conversationId: params.id,
        expectedEpoch: body.expected_epoch!,
        actorUserId: ctx.userId,
        toState: 'CLOSED'
      }, db);
      auditRepo.append({
        tenantId: ctx.tenantId,
        actorUserId: ctx.userId,
        action: 'conversation:close',
        resourceType: 'conversation',
        resourceId: params.id,
        result: 'success',
        correlationId: request.correlationId,
        metadata: { epoch: updated.epoch }
      }, db);
      realtime.publish(ctx.tenantId, { type: 'conversation.updated', conversationId: params.id, epoch: updated.epoch });
      return { statusCode: 200, body: updated };
    });
  });

  app.post('/v1/conversations/:id/messages', async (request, reply) => {
    const ctx = requireAuth(request, 'message:send_manual');
    const key = requireIdempotencyKey(request);
    const params = request.params as { id: string };
    const body = request.body as {
      body?: string;
      template_name?: string;
      template_language?: string;
    } | null;
    if (typeof body?.body !== 'string' || body.body.trim().length === 0) {
      throw new ValidationError('body is required');
    }
    if (body.template_name !== undefined && (typeof body.template_name !== 'string' || !/^[a-z0-9_]{1,128}$/.test(body.template_name))) {
      throw new ValidationError('template_name must match lowercase alphanumeric/underscore pattern');
    }
    if (body.template_language !== undefined && (typeof body.template_language !== 'string' || !/^[a-z]{2}(_[A-Z]{2})?$/.test(body.template_language))) {
      throw new ValidationError('template_language must be a valid locale code (e.g. pt_BR, en_US)');
    }
    const result = convRepo.sendManualMessage({
      tenantId: ctx.tenantId,
      conversationId: params.id,
      userId: ctx.userId,
      body: body.body,
      clientRequestId: key,
      templateName: body.template_name ?? null,
      templateLanguage: body.template_language ?? null
    });
    if (!result.deduplicated) {
      realtime.publish(ctx.tenantId, {
        type: 'message.created',
        conversationId: params.id,
        seq: result.message.seq
      });
    }
    return reply.status(result.deduplicated ? 200 : 201).send(result);
  });

  app.get('/v1/outbox', async (request) => {
    const ctx = requireAuth(request, 'conversation:read');
    return { items: inboxOutboxRepo.listOutboxByTenant(ctx.tenantId) };
  });

  await app.register(async (scope) => {
    registerSupportDeskRoutes(scope, {
      sqlite: options.sqlite,
      identity,
      realtime,
      requireAuth,
      requireIdempotencyKey,
      executeIdempotent
    });
  });

  await app.register(async (scope) => {
    registerRagRoutes(scope, {
      sqlite: options.sqlite,
      ...(options.ragClient ? { ragClient: options.ragClient } : {}),
      ...(options.copilotLlm ? { copilotLlm: options.copilotLlm } : {}),
      requireAuth
    });
  });

  // Audit (auditor role only)
  app.get('/v1/audit', async (request) => {
    const ctx = requireAuth(request, 'audit:read');
    const query = request.query as { limit?: string };
    const limit = integerQuery(query.limit, 50, 1);
    return { items: auditRepo.listByTenant(ctx.tenantId, limit) };
  });

  // Local simulator routes
  app.post('/v1/simulator/inbound', async (request, reply) => {
    if (whatsappMode !== 'simulator') {
      throw new DomainError('SIMULATOR_DISABLED', 'Simulator disabled in current mode', 403);
    }
    const ctx = requireAuth(request, 'simulator:use');
    const res = simulator.injectInbound(ctx.tenantId, request.body);
    return reply.status(res.duplicated ? 200 : 202).send(res);
  });

  app.post('/v1/simulator/conversations/:id/inbound', async (request, reply) => {
    if (whatsappMode !== 'simulator') {
      throw new DomainError('SIMULATOR_DISABLED', 'Simulator disabled in current mode', 403);
    }
    const ctx = requireAuth(request, 'simulator:use');
    const params = request.params as { id: string };
    const body = request.body as { body?: string } | null;
    if (typeof body?.body !== 'string' || body.body.trim().length === 0) {
      throw new ValidationError('body is required');
    }
    const conv = convRepo.getById(ctx.tenantId, params.id);
    const channelRow = options.sqlite.db
      .prepare(`SELECT external_number FROM channels WHERE tenant_id = ? AND id = ? AND provider = 'simulator'`)
      .get(ctx.tenantId, conv.channelId) as { external_number: string } | undefined;
    const identityRow = options.sqlite.db
      .prepare(`SELECT type, value, scope FROM contact_identities WHERE tenant_id = ? AND contact_id = ? LIMIT 1`)
      .get(ctx.tenantId, conv.contactId) as { type: 'phone_e164' | 'bsuid' | 'username' | 'simulator_id'; value: string; scope: string } | undefined;
    if (!channelRow || !identityRow) {
      throw new DomainError('NOT_FOUND', 'Simulator channel or contact identity not found', 404);
    }
    const res = simulator.injectInbound(ctx.tenantId, {
      event_key: `conv-${conv.id.slice(0, 8)}-${Date.now()}-${randomUUID().slice(0, 6)}`,
      channel_external_number: channelRow.external_number,
      contact_identity: {
        type: identityRow.type,
        value: identityRow.value,
        scope: identityRow.scope
      },
      body: body.body.trim()
    });
    return reply.status(res.duplicated ? 200 : 202).send(res);
  });

  app.get('/v1/simulator/outbox', async (request) => {
    if (whatsappMode !== 'simulator') {
      throw new DomainError('SIMULATOR_DISABLED', 'Simulator disabled in current mode', 403);
    }
    const ctx = requireAuth(request, 'simulator:use');
    return { items: inboxOutboxRepo.listOutboxByTenant(ctx.tenantId) };
  });

  if (whatsappMode === 'whatsapp') {
    const credentials = options.whatsappWebhook ?? (options.metaWhatsApp
      ? { appSecret: options.metaWhatsApp.appSecret, verifyToken: options.metaWhatsApp.verifyToken }
      : undefined);
    if (!credentials?.appSecret.trim() || !credentials.verifyToken.trim()) {
      throw new Error('WhatsApp webhook credentials are required in whatsapp mode');
    }
    await app.register(async (scope) => {
      registerWhatsAppWebhook(scope, options.sqlite, credentials);
    });
  }

  if (whatsappMode === 'whatsapp_simulator') {
    const metaConfig = options.metaWhatsApp ?? resolveMetaWhatsAppConfig(process.env, {
      simulatorMode: true,
      defaultLocalOrigin: 'http://127.0.0.1:3210'
    });
    await app.register(async (scope) => {
      registerWhatsAppWebhook(scope, options.sqlite, {
        appSecret: metaConfig.appSecret,
        verifyToken: metaConfig.verifyToken
      });
    });
    await app.register(async (scope) => {
      registerWhatsAppEmulatorRoutes(scope, {
        sqlite: options.sqlite,
        config: metaConfig,
        requireAuth,
        ...(options.metaEmulator ? { emulator: options.metaEmulator } : {})
      });
    });
  }

  const mediaService =
    options.mediaService ??
    new MediaPipelineService(options.sqlite, {
      storageDir: process.env.MEDIA_STORAGE_DIR ?? join(tmpdir(), 'maia-connect-media'),
      signingSecret: process.env.MEDIA_SIGNING_SECRET ?? randomUUID(),
      maxBytes: Number(process.env.MEDIA_MAX_BYTES ?? 10 * 1024 * 1024),
      scanner: new ClamAvScanner({
        host: process.env.CLAMAV_HOST ?? '127.0.0.1',
        port: Number(process.env.CLAMAV_PORT ?? 3310)
      })
    });

  await app.register(async (scope) => {
    registerExportRoutes(scope, {
      sqlite: options.sqlite,
      requireAuth,
      ...(options.allowInsecureExportWebhook !== undefined
        ? { allowInsecureExportWebhook: options.allowInsecureExportWebhook }
        : {})
    });
  });

  await app.register(async (scope) => {
    registerMediaRoutes(scope, {
      sqlite: options.sqlite,
      mediaService,
      requireAuth,
      defaultProvider:
        whatsappMode === 'whatsapp' || whatsappMode === 'whatsapp_simulator'
          ? 'whatsapp'
          : whatsappMode === 'twilio'
            ? 'twilio'
            : 'simulator'
    });
  });

  if (whatsappMode === 'twilio') {
    const config = options.twilio ?? twilioConfig(process.env);
    await app.register(async (scope) => registerTwilioWebhook(scope, options.sqlite, config));
  }
  return app;
}
