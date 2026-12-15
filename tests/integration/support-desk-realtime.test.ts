import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IdentityService } from '@maia/identity';
import {
  ChannelRepository,
  ConversationRepository,
  DepartmentRepository,
  runMigrations,
  SqliteDatabase,
  TenantRepository,
  WorkflowRepository
} from '@maia/persistence';
import { LocalSimulatorService } from '@maia/simulator';
import { buildApp } from '../../apps/api/src/app.js';
import { PollingWorker } from '../../apps/worker/src/worker.js';

describe('F3 Support Desk: notes, transfer, multi-attendant admin, metrics, and WebSocket (T03, T05, T09, T16)', () => {
  let sqlite: SqliteDatabase;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let tenantA: string;
  let tenantB: string;
  let adminCookie: string;
  let supervisorCookie: string;
  let attendantACookie: string;
  let attendantBCookie: string;
  let auditorCookie: string;
  let tenantBCookie: string;
  let attendantBId: string;

  async function login(tenantSlug: string, email: string, password: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { tenant_slug: tenantSlug, email, password }
    });
    expect(res.statusCode).toBe(200);
    return res.headers['set-cookie'] as string;
  }

  beforeEach(async () => {
    sqlite = new SqliteDatabase({ path: ':memory:' });
    runMigrations(sqlite);

    const tenants = new TenantRepository(sqlite);
    const channels = new ChannelRepository(sqlite);
    const depts = new DepartmentRepository(sqlite);
    const workflows = new WorkflowRepository(sqlite);
    const identity = new IdentityService(sqlite);

    tenantA = tenants.create({ slug: 'empresa-a', name: 'Empresa A', automationEnabled: false }).id;
    tenantB = tenants.create({ slug: 'empresa-b', name: 'Empresa B', automationEnabled: false }).id;

    channels.create({
      tenantId: tenantA,
      provider: 'simulator',
      externalAccount: 'sim-a',
      externalNumber: '551100001111'
    });
    channels.create({
      tenantId: tenantB,
      provider: 'simulator',
      externalAccount: 'sim-b',
      externalNumber: '551100002222'
    });
    depts.ensureDefaults(tenantA);

    workflows.createDefinition({
      tenantId: tenantA,
      name: 'pedido_v1',
      version: 1,
      systemPrompt: 'Assistente inicial da Empresa A.',
      fields: [
        { key: 'produto', label: 'Produto', type: 'string', required: true },
        { key: 'quantidade', label: 'Quantidade', type: 'integer', required: true }
      ]
    });

    const pwd = 'DeskTestPassword123!';
    const admin = await identity.createUser({ email: 'admin@a.test', displayName: 'Admin A', password: pwd });
    const sup = await identity.createUser({ email: 'sup@a.test', displayName: 'Supervisor A', password: pwd });
    const attA = await identity.createUser({ email: 'att-a@a.test', displayName: 'Atendente A', password: pwd });
    const attB = await identity.createUser({ email: 'att-b@a.test', displayName: 'Atendente B', password: pwd });
    const aud = await identity.createUser({ email: 'aud@a.test', displayName: 'Auditor A', password: pwd });
    const userB = await identity.createUser({ email: 'op@b.test', displayName: 'Operador B', password: pwd });

    attendantBId = attB.id;
    identity.addMembership({ tenantId: tenantA, userId: admin.id, role: 'admin', department: 'comercial' });
    identity.addMembership({ tenantId: tenantA, userId: sup.id, role: 'supervisor', department: 'comercial' });
    identity.addMembership({ tenantId: tenantA, userId: attA.id, role: 'attendant', department: 'comercial' });
    identity.addMembership({ tenantId: tenantA, userId: attB.id, role: 'attendant', department: 'producao' });
    identity.addMembership({ tenantId: tenantA, userId: aud.id, role: 'auditor' });
    identity.addMembership({ tenantId: tenantB, userId: userB.id, role: 'admin' });

    app = await buildApp({ sqlite, whatsappMode: 'simulator' });
    adminCookie = await login('empresa-a', 'admin@a.test', pwd);
    supervisorCookie = await login('empresa-a', 'sup@a.test', pwd);
    attendantACookie = await login('empresa-a', 'att-a@a.test', pwd);
    attendantBCookie = await login('empresa-a', 'att-b@a.test', pwd);
    auditorCookie = await login('empresa-a', 'aud@a.test', pwd);
    tenantBCookie = await login('empresa-b', 'op@b.test', pwd);
  });

  afterEach(async () => {
    await app.close();
    sqlite.close();
  });

  it('keeps internal notes strictly internal (never in messages/outbox) and enforces RBAC', async () => {
    const sim = new LocalSimulatorService(sqlite);
    sim.injectInbound(tenantA, {
      event_key: 'note-evt-1',
      channel_external_number: '551100001111',
      contact_identity: { type: 'simulator_id', value: 'cli-note', display_name: 'Cliente Nota' },
      body: 'Quero fechar o pedido'
    });
    new PollingWorker(sqlite).tick();

    const conv = new ConversationRepository(sqlite).listByTenant(tenantA)[0]!;

    const createNote = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${conv.id}/notes`,
      headers: { cookie: attendantACookie },
      payload: { body: 'OS #991 aprovada — enviar para produção amanhã.' }
    });
    expect(createNote.statusCode).toBe(201);

    const listNotes = await app.inject({
      method: 'GET',
      url: `/v1/conversations/${conv.id}/notes`,
      headers: { cookie: attendantBCookie }
    });
    expect(listNotes.statusCode).toBe(200);
    expect(listNotes.json().items).toHaveLength(1);
    expect(listNotes.json().items[0].body).toContain('OS #991');

    // Internal notes MUST NEVER appear in customer messages or outbox
    const msgCount = sqlite.db.prepare('SELECT COUNT(*) AS total FROM messages WHERE conversation_id = ?').get(conv.id)?.total;
    const outboxCount = sqlite.db.prepare('SELECT COUNT(*) AS total FROM outbox WHERE conversation_id = ?').get(conv.id)?.total;
    expect(msgCount).toBe(1);
    expect(outboxCount).toBe(0);

    // Auditor and other tenant cannot read notes
    expect((await app.inject({ method: 'GET', url: `/v1/conversations/${conv.id}/notes`, headers: { cookie: auditorCookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/v1/conversations/${conv.id}/notes`, headers: { cookie: tenantBCookie } })).statusCode).toBe(404);
  });

  it('enforces multi-attendant transfer, supervisor reassignment, reopen, and workflow record editing', async () => {
    const sim = new LocalSimulatorService(sqlite);
    sim.injectInbound(tenantA, {
      event_key: 'xfer-evt-1',
      channel_external_number: '551100001111',
      contact_identity: { type: 'simulator_id', value: 'cli-xfer', display_name: 'Indústria Alfa' },
      body: 'Preciso de 2000 rótulos'
    });
    new PollingWorker(sqlite).tick();

    const conv = new ConversationRepository(sqlite).listByTenant(tenantA)[0]!;
    expect(conv.state).toBe('QUEUED');

    // Attendant A claims
    const claimA = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${conv.id}/claim`,
      headers: { cookie: attendantACookie, 'idempotency-key': 'claim-a' },
      payload: { expected_epoch: conv.epoch }
    });
    expect(claimA.statusCode).toBe(200);
    const epochAfterClaim = claimA.json().epoch as number;

    // Attendant B cannot steal/transfer Attendant A's conversation
    const stolenXfer = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${conv.id}/transfer`,
      headers: { cookie: attendantBCookie, 'idempotency-key': 'steal-b' },
      payload: { expected_epoch: epochAfterClaim, department: 'producao' }
    });
    expect(stolenXfer.statusCode).toBe(409);

    // Supervisor reassigns to Attendant B (department producao)
    const reassign = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${conv.id}/transfer`,
      headers: { cookie: supervisorCookie, 'idempotency-key': 'sup-reassign' },
      payload: { expected_epoch: epochAfterClaim, department: 'producao', assign_user_id: attendantBId }
    });
    expect(reassign.statusCode).toBe(200);
    expect(reassign.json()).toMatchObject({
      state: 'HUMAN',
      department: 'producao',
      assignedUserId: attendantBId,
      epoch: epochAfterClaim + 1
    });

    // Attendant B edits order/workflow record
    const wfPatch = await app.inject({
      method: 'PATCH',
      url: `/v1/conversations/${conv.id}/workflow`,
      headers: { cookie: attendantBCookie },
      payload: { fields: { produto: 'Rótulo BOPP', quantidade: 2000 }, state: 'COMPLETED' }
    });
    expect(wfPatch.statusCode).toBe(200);
    expect(wfPatch.json().item.fields).toEqual({ produto: 'Rótulo BOPP', quantidade: 2000 });

    // Attendant B closes, then reopens to QUEUED
    const closed = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${conv.id}/close`,
      headers: { cookie: attendantBCookie, 'idempotency-key': 'close-b' },
      payload: { expected_epoch: reassign.json().epoch }
    });
    expect(closed.statusCode).toBe(200);
    expect(closed.json().state).toBe('CLOSED');

    const reopened = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${conv.id}/reopen`,
      headers: { cookie: attendantACookie, 'idempotency-key': 'reopen-a' },
      payload: { expected_epoch: closed.json().epoch }
    });
    expect(reopened.statusCode).toBe(200);
    expect(reopened.json().state).toBe('QUEUED');

    // Enriched queue filtering works
    const waitingRes = await app.inject({
      method: 'GET',
      url: '/v1/conversations?queue=waiting&department=producao',
      headers: { cookie: attendantACookie }
    });
    expect(waitingRes.statusCode).toBe(200);
    expect(waitingRes.json().items).toHaveLength(1);
    expect(waitingRes.json().items[0].contactName).toBe('Indústria Alfa');
  });

  it('manages users, departments, generic workflows, session revocation, and metrics with RBAC', async () => {
    // Attendant denied admin actions
    expect((await app.inject({
      method: 'POST',
      url: '/v1/admin/users',
      headers: { cookie: attendantACookie },
      payload: { email: 'x@a.test', display_name: 'X', password: 'LongPassword123!', role: 'attendant' }
    })).statusCode).toBe(403);

    // Admin creates new attendant
    const created = await app.inject({
      method: 'POST',
      url: '/v1/admin/users',
      headers: { cookie: adminCookie },
      payload: {
        email: 'novo@a.test',
        display_name: 'Novo Atendente',
        password: 'LongPassword123!',
        role: 'attendant',
        department: 'comercial'
      }
    });
    expect(created.statusCode).toBe(201);
    const newUserId = created.json().userId as string;

    // New attendant logs in, then admin deactivates them -> session revoked immediately
    const novoCookie = await login('empresa-a', 'novo@a.test', 'LongPassword123!');
    expect((await app.inject({ method: 'GET', url: '/v1/auth/me', headers: { cookie: novoCookie } })).statusCode).toBe(200);

    const deactivate = await app.inject({
      method: 'PATCH',
      url: `/v1/admin/users/${newUserId}`,
      headers: { cookie: adminCookie },
      payload: { active: false }
    });
    expect(deactivate.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/v1/auth/me', headers: { cookie: novoCookie } })).statusCode).toBe(401);

    // Admin publishes a generic workflow definition
    const wf = await app.inject({
      method: 'POST',
      url: '/v1/admin/workflows',
      headers: { cookie: adminCookie },
      payload: {
        name: 'suporte_generico',
        system_prompt: 'Você é um assistente genérico de atendimento.',
        completion_message: 'Encaminhando para o time técnico.',
        fields: [{ key: 'assunto', label: 'Assunto', type: 'string', required: true }]
      }
    });
    expect(wf.statusCode).toBe(201);
    expect(wf.json().version).toBe(1);

    // Metrics allowed for supervisor/auditor, denied for attendant
    expect((await app.inject({ method: 'GET', url: '/v1/metrics', headers: { cookie: supervisorCookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/v1/metrics', headers: { cookie: auditorCookie } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/v1/metrics', headers: { cookie: attendantACookie } })).statusCode).toBe(403);

    // Web UI assets served with 200
    for (const asset of ['/', '/styles.css', '/app.js', '/i18n.js']) {
      expect((await app.inject({ method: 'GET', url: asset })).statusCode).toBe(200);
    }
  });

  it('authenticates WebSocket, isolates cross-tenant events, and supports REST cursor reconciliation (T09, T16)', async () => {
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const wsBase = address.replace('http://', 'ws://') + '/v1/ws';

    const cookieHeader = (rawSetCookie: string) => rawSetCookie.split(';')[0]!;

    // 1) Unauthenticated WS closed with 4401
    const unauthCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(wsBase);
      ws.addEventListener('close', (ev) => resolve(ev.code));
    });
    expect(unauthCode).toBe(4401);

    // 2) Auditor WS closed with 4403 (no conversation:read permission)
    const auditorCode = await new Promise<number>((resolve) => {
      const ws = new WebSocket(wsBase, { headers: { cookie: cookieHeader(auditorCookie) } } as never);
      ws.addEventListener('close', (ev) => resolve(ev.code));
    });
    expect(auditorCode).toBe(4403);

    // 3) Tenant A and Tenant B connect; Tenant A event reaches ONLY Tenant A without leaking message content
    const eventsA: Array<Record<string, unknown>> = [];
    const eventsB: Array<Record<string, unknown>> = [];

    const openSocket = (cookie: string, bucket: Array<Record<string, unknown>>) =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(wsBase, { headers: { cookie: cookieHeader(cookie) } } as never);
        ws.addEventListener('message', (ev) => {
          const parsed = JSON.parse(String(ev.data)) as Record<string, unknown>;
          bucket.push(parsed);
          if (parsed.type === 'connected') resolve(ws);
        });
        ws.addEventListener('error', (err) => reject(err));
      });

    const wsA = await openSocket(attendantACookie, eventsA);
    const wsB = await openSocket(tenantBCookie, eventsB);

    try {
      const sim = new LocalSimulatorService(sqlite);
      sim.injectInbound(tenantA, {
        event_key: 'ws-evt-1',
        channel_external_number: '551100001111',
        contact_identity: { type: 'simulator_id', value: 'cli-ws', display_name: 'Cliente WS' },
        body: 'Segredo confidencial Tenant A'
      });
      new PollingWorker(sqlite).tick();
      const conv = new ConversationRepository(sqlite).listByTenant(tenantA)[0]!;

      const claimRes = await app.inject({
        method: 'POST',
        url: `/v1/conversations/${conv.id}/claim`,
        headers: { cookie: attendantACookie, 'idempotency-key': 'ws-claim' },
        payload: { expected_epoch: conv.epoch }
      });
      expect(claimRes.statusCode).toBe(200);

      await app.inject({
        method: 'POST',
        url: `/v1/conversations/${conv.id}/messages`,
        headers: { cookie: attendantACookie, 'idempotency-key': 'ws-msg-1' },
        payload: { body: 'Resposta confidencial do atendente' }
      });

      await new Promise((r) => setTimeout(r, 120));

      expect(eventsA.some((e) => e.type === 'conversation.updated' && e.conversationId === conv.id)).toBe(true);
      expect(eventsA.some((e) => e.type === 'message.created' && e.conversationId === conv.id)).toBe(true);
      // Never broadcast message body over WS
      expect(JSON.stringify(eventsA)).not.toContain('Resposta confidencial');
      // Zero cross-tenant events delivered to Tenant B
      expect(eventsB.filter((e) => e.type !== 'connected')).toHaveLength(0);

      // Client reconciles missed messages using REST cursor ?after=1
      const reconciled = await app.inject({
        method: 'GET',
        url: `/v1/conversations/${conv.id}/messages?after=1`,
        headers: { cookie: attendantACookie }
      });
      expect(reconciled.statusCode).toBe(200);
      expect(reconciled.json().items).toHaveLength(1);
      expect(reconciled.json().items[0].body).toBe('Resposta confidencial do atendente');
    } finally {
      wsA.close();
      wsB.close();
    }
  });
});
