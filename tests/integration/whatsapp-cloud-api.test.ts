import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdentityService } from '@maia/identity';
import { validateAndEvaluateAiOutput } from '@maia/llm';
import {
  ChannelRepository,
  ConversationRepository,
  runMigrations,
  SqliteDatabase,
  TenantRepository,
  WorkflowRepository
} from '@maia/persistence';
import {
  MetaCloudApiEmulator,
  MetaWhatsAppAdapter,
  resolveMetaWhatsAppConfig,
  type MetaWhatsAppConfig
} from '@maia/whatsapp';
import { buildApp } from '../../apps/api/src/app.js';
import { PollingWorker, type LlmAdapter } from '../../apps/worker/src/worker.js';

describe('Meta WhatsApp Cloud API adapter and compatible emulator (T01, T02, T04, T06, T07, T08, T09)', () => {
  let sqlite: SqliteDatabase;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let metaConfig: MetaWhatsAppConfig;
  let emulator: MetaCloudApiEmulator;
  let tenantId: string;
  let userId: string;
  let sessionCookie: string;

  const wabaId = '100000000000001';
  const phoneNumberId = '200000000000001';
  const customerPhone = '+5511999990002';

  function injectGraphFetch(): typeof fetch {
    return (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const headers: Record<string, string> = {};
      if (init?.headers) {
        for (const [k, v] of new Headers(init.headers).entries()) {
          headers[k] = v;
        }
      }
      const res = await app.inject({
        method: (init?.method ?? 'POST') as 'POST',
        url: url.pathname + url.search,
        headers,
        payload: typeof init?.body === 'string' ? init.body : undefined
      });
      return new Response(res.body, {
        status: res.statusCode,
        headers: res.headers as Record<string, string>
      });
    }) as typeof fetch;
  }

  beforeEach(async () => {
    sqlite = new SqliteDatabase({ path: ':memory:' });
    runMigrations(sqlite);

    metaConfig = resolveMetaWhatsAppConfig(
      {
        WHATSAPP_APP_SECRET: 'test-meta-app-secret',
        WHATSAPP_VERIFY_TOKEN: 'test-meta-verify-token',
        WHATSAPP_ACCESS_TOKEN: 'test-meta-access-token',
        WHATSAPP_GRAPH_BASE_URL: 'http://127.0.0.1:3210/_emulator/graph',
        WHATSAPP_GRAPH_API_VERSION: 'v22.0',
        WHATSAPP_MAX_RETRIES: '3'
      },
      { simulatorMode: true }
    );
    emulator = new MetaCloudApiEmulator(metaConfig);
    emulator.setFault({ mode: 'normal', autoDeliverStatuses: false });

    const tenants = new TenantRepository(sqlite);
    const channels = new ChannelRepository(sqlite);
    const identity = new IdentityService(sqlite);

    tenantId = tenants.create({
      slug: 'piloto-wa',
      name: 'Piloto WA',
      automationEnabled: true
    }).id;
    channels.create({
      tenantId,
      provider: 'whatsapp',
      externalAccount: wabaId,
      externalNumber: phoneNumberId
    });
    userId = (
      await identity.createUser({
        email: 'op@piloto-wa.test',
        displayName: 'Operador WA',
        password: 'TestPassword123!'
      })
    ).id;
    identity.addMembership({ tenantId, userId, role: 'supervisor' });

    app = await buildApp({
      sqlite,
      whatsappMode: 'whatsapp_simulator',
      metaWhatsApp: metaConfig,
      metaEmulator: emulator
    });

    const loginRes = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: {
        tenant_slug: 'piloto-wa',
        email: 'op@piloto-wa.test',
        password: 'TestPassword123!'
      }
    });
    expect(loginRes.statusCode).toBe(200);
    sessionCookie = loginRes.headers['set-cookie'] as string;
  });

  afterEach(async () => {
    await app.close();
    sqlite.close();
  });

  it('runs full signed Meta webhook -> BOT LLM + workflow -> Graph API dispatch -> completion handoff', async () => {
    const workflows = new WorkflowRepository(sqlite);
    const wfDef = workflows.createDefinition({
      tenantId,
      name: 'triagem_wa',
      version: 1,
      systemPrompt: 'Assistente genérico.',
      fields: [
        { key: 'topic', label: 'Assunto', type: 'string', required: true },
        { key: 'quantity', label: 'Quantidade', type: 'integer', required: true }
      ],
      completionMessage: 'Recebemos tudo! Encaminhando para atendimento humano.'
    });

    let turn = 0;
    const mockLlm: LlmAdapter = {
      async generateReply() {
        turn += 1;
        if (turn === 1) {
          return validateAndEvaluateAiOutput(
            JSON.stringify({
              intent: 'collect',
              answer: 'Qual quantidade você precisa?',
              evidence_ids: [],
              fields: { topic: 'Etiquetas', quantity: null },
              handoff_reason: null
            }),
            wfDef.fields
          );
        }
        return validateAndEvaluateAiOutput(
          JSON.stringify({
            intent: 'collect',
            answer: 'Perfeito!',
            evidence_ids: [],
            fields: { topic: null, quantity: 5000 },
            handoff_reason: null
          }),
          wfDef.fields
        );
      }
    };

    const adapter = new MetaWhatsAppAdapter(sqlite, metaConfig, {
      http: injectGraphFetch(),
      random: () => 0
    });
    const worker = new PollingWorker(sqlite, { llm: mockLlm, transports: [adapter] });

    // Turn 1: signed inbound webhook via emulator API
    const in1 = await app.inject({
      method: 'POST',
      url: '/v1/whatsapp-emulator/inbound',
      headers: { cookie: sessionCookie },
      payload: {
        phone_number_id: phoneNumberId,
        from: customerPhone,
        contact_name: 'Maria Cliente',
        body: 'Preciso de etiquetas'
      }
    });
    expect(in1.statusCode).toBe(202);

    const tick1 = await worker.tickAsync();
    expect(tick1).toMatchObject({ inboxProcessed: true, botEvaluated: true, outboxDispatched: true });

    const convRepo = new ConversationRepository(sqlite);
    const conv = convRepo.listByTenant(tenantId)[0]!;
    expect(conv.state).toBe('BOT');

    // Simulated WhatsApp phone received the bot reply via Meta Graph API JSON contract
    const phoneFeed = await app.inject({
      method: 'GET',
      url: '/v1/whatsapp-emulator/messages',
      headers: { cookie: sessionCookie }
    });
    const phoneMsgs = phoneFeed.json().items as Array<{
      id: string;
      direction: string;
      body: string;
    }>;
    expect(phoneMsgs).toHaveLength(2);
    expect(phoneMsgs[1]).toMatchObject({
      direction: 'business_to_customer',
      body: 'Qual quantidade você precisa?'
    });

    // Turn 2: customer replies -> workflow completes -> handoffBySystem queues completion message
    const in2 = await app.inject({
      method: 'POST',
      url: `/v1/whatsapp-emulator/conversations/${conv.id}/inbound`,
      headers: { cookie: sessionCookie },
      payload: { body: '5000 unidades' }
    });
    expect(in2.statusCode).toBe(202);

    const tick2 = await worker.tickAsync();
    expect(tick2).toMatchObject({ inboxProcessed: true, botEvaluated: true, outboxDispatched: true });

    const updatedConv = convRepo.getById(tenantId, conv.id);
    expect(updatedConv.state).toBe('QUEUED');
    const allMsgs = convRepo.listMessages(tenantId, conv.id);
    const finalMsg = allMsgs.at(-1)!;
    expect(finalMsg.body).toBe('Recebemos tudo! Encaminhando para atendimento humano.');
    expect(finalMsg.delivery?.state).toBe('ACCEPTED');
    expect(finalMsg.providerMessageId).toMatch(/^wamid\.sim\./);
  });

  it('enforces monotonic delivery status without regression and tracks failure separately (T07)', async () => {
    const adapter = new MetaWhatsAppAdapter(sqlite, metaConfig, {
      http: injectGraphFetch(),
      random: () => 0
    });
    const worker = new PollingWorker(sqlite, { transports: [adapter] });

    await app.inject({
      method: 'POST',
      url: '/v1/whatsapp-emulator/inbound',
      headers: { cookie: sessionCookie },
      payload: { from: customerPhone, body: 'Oi' }
    });
    await worker.tickAsync();

    const convRepo = new ConversationRepository(sqlite);
    const conv = convRepo.listByTenant(tenantId)[0]!;
    convRepo.enqueueBotReply({
      tenantId,
      conversationId: conv.id,
      expectedEpoch: conv.epoch,
      body: 'Olá!'
    });
    await worker.tickAsync();

    const outbound = convRepo.listMessages(tenantId, conv.id).at(-1)!;
    expect(outbound.providerMessageId).toMatch(/^wamid\.sim\./);

    // Out-of-order: read arrives BEFORE delivered and sent, then failed arrives
    for (const st of [
      { status: 'read', ts: 1797280003 },
      { status: 'delivered', ts: 1797280002 },
      { status: 'sent', ts: 1797280001 },
      { status: 'failed', ts: 1797280004, error_code: 131026 }
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/whatsapp-emulator/status',
        headers: { cookie: sessionCookie },
        payload: {
          message_id: outbound.providerMessageId,
          recipient_id: customerPhone,
          status: st.status,
          timestamp_seconds: st.ts,
          ...(st.error_code ? { error_code: st.error_code } : {})
        }
      });
      expect(res.statusCode).toBe(202);
      await worker.tickAsync();
    }

    const updated = convRepo.listMessages(tenantId, conv.id).at(-1)!;
    expect(updated.delivery).toEqual({
      state: 'ACCEPTED',
      status: 'read',
      failed: true,
      errorCode: 'META_131026'
    });
  });

  it('blocks free-form text outside 24h UTC window and permits approved templates (T08)', async () => {
    const adapter = new MetaWhatsAppAdapter(sqlite, metaConfig, {
      http: injectGraphFetch(),
      random: () => 0
    });
    const worker = new PollingWorker(sqlite, { transports: [adapter] });

    await app.inject({
      method: 'POST',
      url: '/v1/whatsapp-emulator/inbound',
      headers: { cookie: sessionCookie },
      payload: { from: customerPhone, body: 'Bom dia' }
    });
    await worker.tickAsync();

    const convRepo = new ConversationRepository(sqlite);
    const conv = convRepo.listByTenant(tenantId)[0]!;
    const queued = convRepo.transitionState({
      tenantId,
      conversationId: conv.id,
      expectedEpoch: conv.epoch,
      toState: 'QUEUED'
    });
    const claimed = convRepo.transitionState({
      tenantId,
      conversationId: queued.id,
      expectedEpoch: queued.epoch,
      toState: 'HUMAN',
      assignedUserId: userId
    });

    // Expire 24h customer service window (>25h ago UTC)
    const expRes = await app.inject({
      method: 'POST',
      url: `/v1/whatsapp-emulator/conversations/${claimed.id}/expire-window`,
      headers: { cookie: sessionCookie },
      payload: {}
    });
    expect(expRes.statusCode).toBe(200);

    // 1) Free-form text MUST be cancelled without calling Graph API
    const freeRes = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${claimed.id}/messages`,
      headers: { cookie: sessionCookie, 'idempotency-key': 'free-outside-window' },
      payload: { body: 'Mensagem livre fora da janela' }
    });
    expect(freeRes.statusCode).toBe(201);
    await worker.tickAsync();

    let msgs = convRepo.listMessages(tenantId, claimed.id);
    expect(msgs.at(-1)?.delivery).toMatchObject({
      state: 'CANCELLED',
      errorCode: 'WHATSAPP_WINDOW_CLOSED'
    });

    // 2) Approved template MUST succeed outside the 24h window
    const tplRes = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${claimed.id}/messages`,
      headers: { cookie: sessionCookie, 'idempotency-key': 'tpl-outside-window' },
      payload: {
        body: 'Retomando seu atendimento.',
        template_name: 'retomada_atendimento',
        template_language: 'pt_BR'
      }
    });
    expect(tplRes.statusCode).toBe(201);
    await worker.tickAsync();

    msgs = convRepo.listMessages(tenantId, claimed.id);
    expect(msgs.at(-1)?.delivery).toMatchObject({
      state: 'ACCEPTED',
      status: 'queued'
    });
    const phoneMsgs = emulator.listMessages(customerPhone);
    expect(phoneMsgs.at(-1)).toMatchObject({
      type: 'template',
      templateName: 'retomada_atendimento',
      templateLanguage: 'pt_BR'
    });
  });

  it('retries 429 Retry-After cleanly and leaves ambiguous timeout UNKNOWN without blind retry (T06)', async () => {
    let nowMs = Date.now();
    const clock = () => nowMs;
    const adapter = new MetaWhatsAppAdapter(sqlite, metaConfig, {
      http: injectGraphFetch(),
      clock,
      random: () => 0
    });
    const worker = new PollingWorker(sqlite, { transports: [adapter] });

    await app.inject({
      method: 'POST',
      url: '/v1/whatsapp-emulator/inbound',
      headers: { cookie: sessionCookie },
      payload: { from: customerPhone, body: 'Teste retry' }
    });
    await worker.tickAsync();

    const convRepo = new ConversationRepository(sqlite);
    const conv = convRepo.listByTenant(tenantId)[0]!;

    // 1) One-shot 429 Retry-After: 1s
    emulator.setFault({ mode: 'rate_limit_429', retryAfterSeconds: 1, oneShot: true, autoDeliverStatuses: false });
    convRepo.enqueueBotReply({
      tenantId,
      conversationId: conv.id,
      expectedEpoch: conv.epoch,
      body: 'Mensagem com rate limit'
    });
    await worker.tickAsync();

    let msg = convRepo.listMessages(tenantId, conv.id).at(-1)!;
    expect(msg.delivery?.state).toBe('PENDING');
    expect(msg.delivery?.errorCode).toBe('WHATSAPP_RATE_LIMITED');

    // Fast-forward next_attempt_at to verify retry succeeds
    sqlite.db
      .prepare(`UPDATE outbox SET next_attempt_at = ? WHERE tenant_id = ? AND message_id = ?`)
      .run(new Date(Date.now() - 1000).toISOString(), tenantId, msg.id);
    await worker.tickAsync();

    msg = convRepo.listMessages(tenantId, conv.id).at(-1)!;
    expect(msg.delivery?.state).toBe('ACCEPTED');
    expect(msg.providerMessageId).toMatch(/^wamid\.sim\./);

    // 2) Ambiguous timeout -> UNKNOWN, never blindly retried
    emulator.setFault({ mode: 'timeout_unknown', oneShot: false, autoDeliverStatuses: false });
    convRepo.enqueueBotReply({
      tenantId,
      conversationId: conv.id,
      expectedEpoch: conv.epoch,
      body: 'Mensagem com timeout'
    });
    await worker.tickAsync();

    msg = convRepo.listMessages(tenantId, conv.id).at(-1)!;
    expect(msg.delivery?.state).toBe('UNKNOWN');
    expect(msg.delivery?.errorCode).toBe('WHATSAPP_AMBIGUOUS_RESPONSE');
    expect((await worker.tickAsync()).outboxDispatched).toBe(false);
  });

  it('fences outbound send when a human takes over before Graph API call (T04)', async () => {
    const httpSpy = vi.fn<typeof fetch>(injectGraphFetch());
    const adapter = new MetaWhatsAppAdapter(sqlite, metaConfig, { http: httpSpy, random: () => 0 });
    const worker = new PollingWorker(sqlite, { transports: [adapter] });

    await app.inject({
      method: 'POST',
      url: '/v1/whatsapp-emulator/inbound',
      headers: { cookie: sessionCookie },
      payload: { from: customerPhone, body: 'Preciso falar com humano' }
    });
    await worker.tickAsync();

    const convRepo = new ConversationRepository(sqlite);
    const conv = convRepo.listByTenant(tenantId)[0]!;
    convRepo.enqueueBotReply({
      tenantId,
      conversationId: conv.id,
      expectedEpoch: conv.epoch,
      body: 'Resposta atrasada do bot'
    });

    // Human hands off and claims BEFORE worker dispatches outbox
    const queued = convRepo.transitionState({
      tenantId,
      conversationId: conv.id,
      expectedEpoch: conv.epoch,
      toState: 'QUEUED'
    });
    convRepo.transitionState({
      tenantId,
      conversationId: queued.id,
      expectedEpoch: queued.epoch,
      toState: 'HUMAN',
      assignedUserId: userId
    });

    await worker.tickAsync();
    expect(httpSpy).not.toHaveBeenCalled();
    expect(convRepo.listMessages(tenantId, conv.id).at(-1)?.delivery).toMatchObject({
      state: 'CANCELLED',
      errorCode: 'WHATSAPP_ROUTE_OR_EPOCH_CHANGED'
    });
  });

  it('disables emulator endpoints in production whatsapp mode and isolates tenants (T09)', async () => {
    const prodApp = await buildApp({
      sqlite,
      whatsappMode: 'whatsapp',
      whatsappWebhook: { appSecret: 'prod-secret', verifyToken: 'prod-verify' }
    });
    try {
      const emuGraph = await prodApp.inject({
        method: 'POST',
        url: `/_emulator/graph/v22.0/${phoneNumberId}/messages`,
        payload: {}
      });
      expect(emuGraph.statusCode).toBe(404);
      const emuApi = await prodApp.inject({
        method: 'GET',
        url: '/v1/whatsapp-emulator/messages',
        headers: { cookie: sessionCookie }
      });
      expect(emuApi.statusCode).toBe(404);
    } finally {
      await prodApp.close();
    }

    // Tenant B cannot see Tenant A emulator messages
    const tenantB = new TenantRepository(sqlite).create({ slug: 'tenant-b', name: 'Tenant B' });
    const identity = new IdentityService(sqlite);
    const userB = await identity.createUser({
      email: 'op@tenant-b.test',
      displayName: 'Op B',
      password: 'TestPassword123!'
    });
    identity.addMembership({ tenantId: tenantB.id, userId: userB.id, role: 'supervisor' });

    await app.inject({
      method: 'POST',
      url: '/v1/whatsapp-emulator/inbound',
      headers: { cookie: sessionCookie },
      payload: { from: customerPhone, body: 'Dado confidencial Tenant A' }
    });

    const loginB = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { tenant_slug: 'tenant-b', email: 'op@tenant-b.test', password: 'TestPassword123!' }
    });
    const cookieB = loginB.headers['set-cookie'] as string;

    const feedB = await app.inject({
      method: 'GET',
      url: '/v1/whatsapp-emulator/messages',
      headers: { cookie: cookieB }
    });
    expect(feedB.statusCode).toBe(200);
    expect(feedB.json().items).toEqual([]);
  });
});
