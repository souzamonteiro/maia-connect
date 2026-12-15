import type { FastifyInstance, FastifyRequest } from 'fastify';
import { DomainError, ValidationError, type PermissionAction, type RagEvidenceItem } from '@maia/domain';
import type { AuthContext } from '@maia/identity';
import type { LlmDecision, LlmGenerateInput } from '@maia/llm';
import {
  AuditRepository,
  ConversationRepository,
  RagRepository,
  WorkflowRepository,
  type SqliteDatabase
} from '@maia/persistence';
import type { MaiaRagClient } from '@maia/rag';

export interface CopilotLlm {
  generateReply(input: LlmGenerateInput): Promise<LlmDecision>;
  getModel?(): string;
}

export interface RegisterRagRoutesOptions {
  sqlite: SqliteDatabase;
  ragClient?: MaiaRagClient;
  copilotLlm?: CopilotLlm;
  requireAuth: (request: FastifyRequest, action?: PermissionAction) => AuthContext;
}

export function registerRagRoutes(
  app: FastifyInstance,
  options: RegisterRagRoutesOptions
): void {
  const ragRepo = new RagRepository(options.sqlite);
  const convRepo = new ConversationRepository(options.sqlite);
  const workflowRepo = new WorkflowRepository(options.sqlite);
  const auditRepo = new AuditRepository(options.sqlite);

  // Stored RAG citations for a conversation (visible to operators on the right panel)
  app.get('/v1/conversations/:id/evidence', async (request) => {
    const ctx = options.requireAuth(request, 'conversation:read');
    const params = request.params as { id: string };
    return { items: ragRepo.listConversationEvidence(ctx.tenantId, params.id) };
  });

  // Human copilot draft suggestion (NEVER auto-sends or writes to outbox)
  app.post('/v1/conversations/:id/suggest', async (request) => {
    const ctx = options.requireAuth(request, 'message:send_manual');
    const params = request.params as { id: string };
    const conv = convRepo.getById(ctx.tenantId, params.id);
    const messages = convRepo.listMessages(ctx.tenantId, conv.id, 0, 20);
    const wfDef = workflowRepo.getActiveDefinition(ctx.tenantId);
    const wfInst = workflowRepo.getInstanceByConversation(ctx.tenantId, conv.id);

    const ragConfig = ragRepo.getConfig(ctx.tenantId);
    let evidence: RagEvidenceItem[] = [];
    if (options.ragClient && ragConfig.enabled && ragConfig.collectionId) {
      const recentCustomer = messages
        .filter((m) => m.actor === 'customer')
        .slice(-2)
        .map((m) => m.body)
        .join('\n');
      if (recentCustomer.trim()) {
        evidence = await options.ragClient.search({
          query: recentCustomer,
          collectionId: ragConfig.collectionId,
          topK: ragConfig.topK,
          minScore: ragConfig.minScore
        });
      }
    }

    if (!options.copilotLlm) {
      throw new DomainError('LLM_DISABLED', 'Copilot LLM is not configured in the API process', 503);
    }

    const decision = await options.copilotLlm.generateReply({
      conversationId: conv.id,
      history: messages
        .filter((m) => m.actor === 'customer' || m.actor === 'bot' || m.actor === 'human')
        .map((m) => ({ role: m.actor as 'customer' | 'bot' | 'human', body: m.body })),
      workflowDefinition: wfDef,
      collectedFields: wfInst?.fields ?? null,
      ragEvidence: evidence
    });

    const draft =
      decision.kind === 'reply'
        ? decision.response.answer
        : (decision.response?.answer ?? '');
    const citedIds = new Set(decision.response?.evidence_ids ?? []);
    const matchedEvidence =
      citedIds.size > 0 ? evidence.filter((e) => citedIds.has(e.evidenceId)) : evidence;

    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'copilot:suggest',
      resourceType: 'conversation',
      resourceId: conv.id,
      result: 'success',
      correlationId: request.correlationId,
      metadata: {
        decisionKind: decision.kind,
        evidenceCount: matchedEvidence.length
      }
    });

    return {
      draft,
      decisionKind: decision.kind,
      handoffReason: decision.kind === 'handoff' ? decision.reason : null,
      evidence: matchedEvidence,
      ragEnabled: ragConfig.enabled && Boolean(ragConfig.collectionId),
      model: options.copilotLlm.getModel?.() ?? null
    };
  });

  // Admin: inspect Maia RAG connection, tenant config, available collections, and tenant documents
  app.get('/v1/admin/rag', async (request) => {
    const ctx = options.requireAuth(request, 'workflow:manage');
    const config = ragRepo.getConfig(ctx.tenantId);

    if (!options.ragClient) {
      return {
        health: { ok: false, service: 'maia-rag', version: 'not-configured' },
        config,
        collections: [],
        documents: []
      };
    }

    const health = await options.ragClient.health();
    const collections = health.ok
      ? await options.ragClient.listCollections().catch(() => [])
      : [];
    const documents =
      health.ok && config.collectionId
        ? await options.ragClient.listDocuments(config.collectionId).catch(() => [])
        : [];

    return { health, config, collections, documents };
  });

  // Admin: bind tenant to a Maia RAG collection & configure retrieval parameters
  app.put('/v1/admin/rag', async (request) => {
    const ctx = options.requireAuth(request, 'workflow:manage');
    const body = request.body as {
      enabled?: boolean;
      collection_id?: string | null;
      collection_name?: string | null;
      top_k?: number;
      min_score?: number;
    } | null;

    if (typeof body?.enabled !== 'boolean') {
      throw new ValidationError('enabled boolean is required');
    }

    const updated = ragRepo.upsertConfig({
      tenantId: ctx.tenantId,
      enabled: body.enabled,
      collectionId: body.collection_id ?? null,
      collectionName: body.collection_name ?? null,
      ...(body.top_k !== undefined ? { topK: body.top_k } : {}),
      ...(body.min_score !== undefined ? { minScore: body.min_score } : {})
    });

    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'rag:update_config',
      resourceType: 'tenant_rag_config',
      resourceId: ctx.tenantId,
      result: 'success',
      correlationId: request.correlationId,
      metadata: {
        enabled: updated.enabled,
        collectionId: updated.collectionId,
        topK: updated.topK,
        minScore: updated.minScore
      }
    });

    return updated;
  });

  // Admin: create a dedicated collection in Maia RAG and bind it to this tenant
  app.post('/v1/admin/rag/collections', async (request, reply) => {
    const ctx = options.requireAuth(request, 'workflow:manage');
    if (!options.ragClient) {
      throw new DomainError('RAG_UNAVAILABLE', 'Maia RAG client is not configured', 503);
    }
    const body = request.body as { name?: string; description?: string; bind?: boolean } | null;
    if (typeof body?.name !== 'string' || body.name.trim().length < 2 || body.name.trim().length > 100) {
      throw new ValidationError('name must be 2-100 characters');
    }

    const created = await options.ragClient.createCollection(body.name, body.description ?? '');
    if (body.bind !== false) {
      ragRepo.upsertConfig({
        tenantId: ctx.tenantId,
        enabled: true,
        collectionId: created.id,
        collectionName: created.name
      });
    }

    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'rag:create_collection',
      resourceType: 'rag_collection',
      resourceId: created.id,
      result: 'success',
      correlationId: request.correlationId,
      metadata: { name: created.name, bound: body.bind !== false }
    });

    return reply.status(201).send(created);
  });

  // Admin: upload a text/Markdown/CSV/JSON document directly to the tenant's bound Maia RAG collection
  app.post('/v1/admin/rag/documents', { bodyLimit: 1024 * 1024 }, async (request, reply) => {
    const ctx = options.requireAuth(request, 'workflow:manage');
    if (!options.ragClient) {
      throw new DomainError('RAG_UNAVAILABLE', 'Maia RAG client is not configured', 503);
    }
    const config = ragRepo.getConfig(ctx.tenantId);
    if (!config.collectionId) {
      throw new ValidationError('Bind a Maia RAG collection to this tenant before uploading documents');
    }

    const body = request.body as {
      filename?: string;
      content?: string;
      mime_type?: string;
    } | null;

    if (
      typeof body?.filename !== 'string' ||
      body.filename.trim().length < 1 ||
      typeof body?.content !== 'string' ||
      body.content.trim().length < 1
    ) {
      throw new ValidationError('filename and non-empty content are required');
    }

    const ingested = await options.ragClient.uploadDocument({
      collectionId: config.collectionId,
      filename: body.filename.trim(),
      content: body.content,
      ...(body.mime_type ? { mimeType: body.mime_type } : {}),
      aiClassification: false
    });

    auditRepo.append({
      tenantId: ctx.tenantId,
      actorUserId: ctx.userId,
      action: 'rag:upload_document',
      resourceType: 'rag_document',
      resourceId: ingested.id || body.filename.trim(),
      result: 'success',
      correlationId: request.correlationId,
      metadata: { collectionId: config.collectionId, filename: ingested.filename }
    });

    return reply.status(201).send(ingested);
  });
}
