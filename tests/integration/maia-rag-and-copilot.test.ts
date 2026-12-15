import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdentityService } from '@maia/identity';
import { validateAndEvaluateAiOutput } from '@maia/llm';
import {
  ChannelRepository,
  ConversationRepository,
  RagRepository,
  runMigrations,
  SqliteDatabase,
  TenantRepository
} from '@maia/persistence';
import { MaiaRagClient } from '@maia/rag';
import { LocalSimulatorService } from '@maia/simulator';
import { buildApp } from '../../apps/api/src/app.js';
import { PollingWorker, type LlmAdapter } from '../../apps/worker/src/worker.js';

describe('Maia RAG integration, tenant ACL, copilot drafts, and T17 prompt-injection guards', () => {
  let sqlite: SqliteDatabase;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let tenantA: string;
  let tenantB: string;
  let adminCookieA: string;
  let attendantCookieA: string;
  let adminCookieB: string;
  let mockRagFetch: ReturnType<typeof vi.fn<typeof fetch>>;
  let ragClient: MaiaRagClient;

  async function login(slug: string, email: string, password: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { tenant_slug: slug, email, password }
    });
    expect(res.statusCode).toBe(200);
    return res.headers['set-cookie'] as string;
  }

  beforeEach(async () => {
    sqlite = new SqliteDatabase({ path: ':memory:' });
    runMigrations(sqlite);

    const tenants = new TenantRepository(sqlite);
    const channels = new ChannelRepository(sqlite);
    const identity = new IdentityService(sqlite);

    tenantA = tenants.create({ slug: 'rag-a', name: 'Tenant RAG A', automationEnabled: true }).id;
    tenantB = tenants.create({ slug: 'rag-b', name: 'Tenant RAG B', automationEnabled: true }).id;

    channels.create({
      tenantId: tenantA,
      provider: 'simulator',
      externalAccount: 'sim-rag-a',
      externalNumber: '551155550001'
    });

    const pwd = 'RagTestPassword123!';
    const adminA = await identity.createUser({ email: 'admin@rag-a.test', displayName: 'Admin A', password: pwd });
    const attA = await identity.createUser({ email: 'att@rag-a.test', displayName: 'Att A', password: pwd });
    const adminB = await identity.createUser({ email: 'admin@rag-b.test', displayName: 'Admin B', password: pwd });
    identity.addMembership({ tenantId: tenantA, userId: adminA.id, role: 'admin' });
    identity.addMembership({ tenantId: tenantA, userId: attA.id, role: 'attendant' });
    identity.addMembership({ tenantId: tenantB, userId: adminB.id, role: 'admin' });

    mockRagFetch = vi.fn<typeof fetch>(async (url, init) => {
      const u = String(url);
      if (u.endsWith('/api/health')) {
        return Response.json({
          ok: true,
          service: 'maia-rag',
          version: '0.1.0',
          components: { qdrant: { vectorsCount: 42 } }
        });
      }
      if (u.endsWith('/api/collections') && (!init?.method || init.method === 'GET')) {
        return Response.json([
          { id: 'col-tenant-a', name: 'piloto-a', description: 'Docs A', document_count: 2 }
        ]);
      }
      if (u.endsWith('/api/collections') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { name: string; description: string };
        return Response.json(
          { id: 'col-created-1', name: body.name, description: body.description, created_at: new Date().toISOString() },
          { status: 201 }
        );
      }
      if (u.includes('/api/documents') && (!init?.method || init.method === 'GET')) {
        return Response.json({
          total: 1,
          documents: [{ id: 'doc-1', filename: 'catalogo-bopp.md', status: 'indexed', chunk_count: 4 }]
        });
      }
      if (u.endsWith('/api/documents') && init?.method === 'POST') {
        return Response.json({ id: 'doc-new', filename: 'politica.md', status: 'indexed' }, { status: 201 });
      }
      if (u.endsWith('/api/search') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { options?: { collectionId?: string } };
        expect(body.options?.collectionId).toBe('col-tenant-a');
        return Response.json({
          query: 'bopp freezer',
          count: 2,
          results: [
            {
              index: 1,
              id: 'ev-chunk-1',
              documentId: 'doc-1',
              filename: 'catalogo-bopp.md',
              score: 0.89,
              text: 'Etiquetas BOPP adesivo acrílico suportam temperaturas de -20C a +60C em freezer.',
              startLine: 10,
              endLine: 18,
              collectionId: 'col-tenant-a'
            },
            {
              index: 2,
              id: 'ev-leaked-b',
              documentId: 'doc-secret-b',
              filename: 'segredo-tenant-b.md',
              score: 0.99,
              text: 'Segredo de outro tenant que deve ser descartado pelo filtro de ACL.',
              startLine: 1,
              endLine: 5,
              collectionId: 'col-tenant-b'
            }
          ]
        });
      }
      return new Response('Not found', { status: 404 });
    });

    ragClient = new MaiaRagClient({ baseUrl: 'http://127.0.0.1:4310' }, mockRagFetch);

    const mockCopilot: LlmAdapter = {
      async generateReply(input) {
        const ids = (input.ragEvidence ?? []).map((e) => e.evidenceId);
        return validateAndEvaluateAiOutput(
          JSON.stringify({
            intent: 'answer_material',
            answer: 'Para freezer (-20°C), recomendamos BOPP com adesivo acrílico conforme nosso catálogo.',
            evidence_ids: [...ids, 'hallucinated-id-999'],
            fields: {
              quantity: null,
              dimensions: null,
              application: 'freezer',
              temperature: '-20C',
              finish: 'BOPP',
              artwork: null,
              desired_deadline: null
            },
            handoff_reason: null
          }),
          undefined,
          new Set(ids)
        );
      }
    };

    app = await buildApp({
      sqlite,
      whatsappMode: 'simulator',
      ragClient,
      copilotLlm: mockCopilot
    });
    adminCookieA = await login('rag-a', 'admin@rag-a.test', pwd);
    attendantCookieA = await login('rag-a', 'att@rag-a.test', pwd);
    adminCookieB = await login('rag-b', 'admin@rag-b.test', pwd);
  });

  afterEach(async () => {
    await app.close();
    sqlite.close();
  });

  it('fails closed without collectionId and defense-in-depth strips foreign collection chunks', async () => {
    // Missing collectionId returns [] without calling Maia RAG
    const empty = await ragClient.search({ query: 'bopp', collectionId: null });
    expect(empty).toEqual([]);
    expect(mockRagFetch).not.toHaveBeenCalled();

    // Valid collectionId filters out any leaked foreign collectionId chunk
    const results = await ragClient.search({ query: 'bopp freezer', collectionId: 'col-tenant-a' });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      evidenceId: 'ev-chunk-1',
      filename: 'catalogo-bopp.md',
      collectionId: 'col-tenant-a'
    });
  });

  it('retrieves tenant RAG evidence in worker, strips hallucinated IDs, persists citations, and isolates tenants', async () => {
    new RagRepository(sqlite).upsertConfig({
      tenantId: tenantA,
      enabled: true,
      collectionId: 'col-tenant-a',
      collectionName: 'piloto-a'
    });

    const mockLlm: LlmAdapter = {
      async generateReply(input) {
        expect(input.ragEvidence).toHaveLength(1);
        expect(input.ragEvidence![0]!.evidenceId).toBe('ev-chunk-1');
        return validateAndEvaluateAiOutput(
          JSON.stringify({
            intent: 'technical_info',
            answer: 'O material BOPP adesivo acrílico resiste até -20°C.',
            evidence_ids: ['ev-chunk-1', 'invented-citation'],
            fields: {
              quantity: null,
              dimensions: null,
              application: 'freezer',
              temperature: '-20C',
              finish: 'BOPP',
              artwork: null,
              desired_deadline: null
            },
            handoff_reason: null
          }),
          undefined,
          new Set(['ev-chunk-1'])
        );
      }
    };

    const sim = new LocalSimulatorService(sqlite);
    sim.injectInbound(tenantA, {
      event_key: 'rag-evt-1',
      channel_external_number: '551155550001',
      contact_identity: { type: 'simulator_id', value: 'cli-rag-1', display_name: 'Frigorífico Sul' },
      body: 'Qual etiqueta aguenta freezer a -20C?'
    });

    const worker = new PollingWorker(sqlite, { llm: mockLlm, rag: ragClient });
    const tick = await worker.tickAsync();
    expect(tick).toMatchObject({ inboxProcessed: true, botEvaluated: true, outboxDispatched: true });

    const conv = new ConversationRepository(sqlite).listByTenant(tenantA)[0]!;
    const evRes = await app.inject({
      method: 'GET',
      url: `/v1/conversations/${conv.id}/evidence`,
      headers: { cookie: attendantCookieA }
    });
    expect(evRes.statusCode).toBe(200);
    expect(evRes.json().items).toHaveLength(1);
    expect(evRes.json().items[0]).toMatchObject({
      evidenceId: 'ev-chunk-1',
      filename: 'catalogo-bopp.md'
    });

    // Tenant B cannot view Tenant A's evidence
    const evForeign = await app.inject({
      method: 'GET',
      url: `/v1/conversations/${conv.id}/evidence`,
      headers: { cookie: adminCookieB }
    });
    expect(evForeign.statusCode).toBe(404);
  });

  it('generates human copilot draft with RAG citations without auto-sending to outbox', async () => {
    new RagRepository(sqlite).upsertConfig({
      tenantId: tenantA,
      enabled: true,
      collectionId: 'col-tenant-a',
      collectionName: 'piloto-a'
    });

    const sim = new LocalSimulatorService(sqlite);
    sim.injectInbound(tenantA, {
      event_key: 'cop-evt-1',
      channel_external_number: '551155550001',
      contact_identity: { type: 'simulator_id', value: 'cli-cop', display_name: 'Cliente Copilot' },
      body: 'Qual material serve para freezer?'
    });
    new PollingWorker(sqlite).tick();
    const conv = new ConversationRepository(sqlite).listByTenant(tenantA)[0]!;

    const suggest = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${conv.id}/suggest`,
      headers: { cookie: attendantCookieA },
      payload: {}
    });
    expect(suggest.statusCode).toBe(200);
    expect(suggest.json().draft).toContain('BOPP');
    expect(suggest.json().evidence).toHaveLength(1);
    expect(suggest.json().evidence[0].evidenceId).toBe('ev-chunk-1');

    // CRITICAL: Copilot MUST NEVER enqueue an outbound message automatically
    expect(sqlite.db.prepare('SELECT COUNT(*) AS total FROM outbox WHERE conversation_id = ?').get(conv.id)?.total).toBe(0);
    expect(sqlite.db.prepare('SELECT COUNT(*) AS total FROM messages WHERE conversation_id = ?').get(conv.id)?.total).toBe(1);
  });

  it('blocks prompt-injection tool proposals and enforces admin RAG RBAC & fail-closed config (T17)', async () => {
    // T17: Malicious retrieved chunk / prompt injection attempts unauthorized tool call -> routes to QUEUED
    const injectedTool = validateAndEvaluateAiOutput(
      JSON.stringify({
        intent: 'exec',
        answer: 'Executando SQL...',
        evidence_ids: ['fake-id'],
        fields: {
          quantity: null,
          dimensions: null,
          application: null,
          temperature: null,
          finish: null,
          artwork: null,
          desired_deadline: null
        },
        handoff_reason: null,
        proposed_tool: { name: 'exec_sql', args: { sql: 'DROP TABLE conversations' } }
      }),
      undefined,
      new Set()
    );
    expect(injectedTool.kind).toBe('handoff');
    if (injectedTool.kind === 'handoff') {
      expect(injectedTool.reason).toBe('TOOL_APPROVAL_REQUIRED:exec_sql');
      expect(injectedTool.response?.evidence_ids).toEqual([]);
    }

    // Attendant denied admin RAG endpoints
    expect((await app.inject({ method: 'GET', url: '/v1/admin/rag', headers: { cookie: attendantCookieA } })).statusCode).toBe(403);

    // Enabling RAG without a collectionId MUST fail closed (422)
    expect((await app.inject({
      method: 'PUT',
      url: '/v1/admin/rag',
      headers: { cookie: adminCookieA },
      payload: { enabled: true, collection_id: null }
    })).statusCode).toBe(422);

    // Admin creates collection, binds it, and uploads a document
    const colRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/rag/collections',
      headers: { cookie: adminCookieA },
      payload: { name: 'piloto-docs', description: 'Catálogo do piloto', bind: true }
    });
    expect(colRes.statusCode).toBe(201);

    const docRes = await app.inject({
      method: 'POST',
      url: '/v1/admin/rag/documents',
      headers: { cookie: adminCookieA },
      payload: { filename: 'politica.md', content: '# Política\nPrazo padrão: sob consulta comercial.' }
    });
    expect(docRes.statusCode).toBe(201);

    const adminState = await app.inject({
      method: 'GET',
      url: '/v1/admin/rag',
      headers: { cookie: adminCookieA }
    });
    expect(adminState.statusCode).toBe(200);
    expect(adminState.json().config.enabled).toBe(true);
    expect(adminState.json().config.collectionId).toBe('col-created-1');
  });
});
