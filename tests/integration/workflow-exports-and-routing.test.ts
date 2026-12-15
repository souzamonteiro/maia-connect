import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdentityService } from '@maia/identity';
import { buildLlmMessages, validateAndEvaluateAiOutput } from '@maia/llm';
import {
  ChannelRepository,
  ConversationRepository,
  DepartmentRepository,
  runMigrations,
  SqliteDatabase,
  TenantRepository
} from '@maia/persistence';
import { LocalSimulatorService } from '@maia/simulator';
import { buildApp } from '../../apps/api/src/app.js';
import { PollingWorker, type LlmAdapter } from '../../apps/worker/src/worker.js';

describe('Generic configurable workflows, department routing, and ERP JSON/CSV/Webhook exports', () => {
  let sqlite: SqliteDatabase;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let tenantA: string;
  let tenantB: string;
  let adminCookieA: string;
  let adminCookieB: string;

  async function login(slug: string, email: string, password: string): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { tenant_slug: slug, email, password }
    });
    expect(res.statusCode).toBe(200);
    return String(res.headers['set-cookie']);
  }

  beforeEach(async () => {
    sqlite = new SqliteDatabase({ path: ':memory:' });
    runMigrations(sqlite);

    const tenants = new TenantRepository(sqlite);
    const channels = new ChannelRepository(sqlite);
    const depts = new DepartmentRepository(sqlite);
    const identity = new IdentityService(sqlite);

    tenantA = tenants.create({ slug: 'clinica-a', name: 'Clínica A', automationEnabled: true }).id;
    tenantB = tenants.create({ slug: 'clinica-b', name: 'Clínica B', automationEnabled: true }).id;

    depts.create({ tenantId: tenantA, slug: 'agendamento', name: 'Agendamento', slaMinutes: 10 });
    depts.create({ tenantId: tenantA, slug: 'enfermagem', name: 'Enfermagem', slaMinutes: 5 });

    channels.create({
      tenantId: tenantA,
      provider: 'simulator',
      externalAccount: 'sim-clin-a',
      externalNumber: '551177770001'
    });

    const pwd = 'ExportTestPassword123!';
    const adminA = await identity.createUser({ email: 'admin@clinica-a.test', displayName: 'Admin A', password: pwd });
    const adminB = await identity.createUser({ email: 'admin@clinica-b.test', displayName: 'Admin B', password: pwd });
    identity.addMembership({ tenantId: tenantA, userId: adminA.id, role: 'admin' });
    identity.addMembership({ tenantId: tenantB, userId: adminB.id, role: 'admin' });

    app = await buildApp({
      sqlite,
      whatsappMode: 'simulator',
      allowInsecureExportWebhook: false
    });
    adminCookieA = await login('clinica-a', 'admin@clinica-a.test', pwd);
    adminCookieB = await login('clinica-b', 'admin@clinica-b.test', pwd);
  });

  afterEach(async () => {
    await app.close();
    sqlite.close();
  });

  it('configures a non-label workflow with stages/routing, collects fields, routes to target department, exports JSON/CSV, and delivers HMAC-signed ERP webhook', async () => {
    // 1. Admin publishes a completely generic non-label workflow (medical clinic triage)
    const createWf = await app.inject({
      method: 'POST',
      url: '/v1/admin/workflows',
      headers: { cookie: adminCookieA },
      payload: {
        name: 'triagem_clinica',
        system_prompt: 'Você é o assistente de triagem da Clínica A. Colete especialidade, convênio e turno.',
        completion_message: 'Triagem concluída! Encaminhando ao agendamento.',
        target_department: 'agendamento',
        handoff_department: 'enfermagem',
        export_on_complete: true,
        fields: [
          { key: 'specialty', label: 'Especialidade', type: 'string', required: true },
          { key: 'health_plan', label: 'Convênio', type: 'string', required: true },
          { key: 'age_years', label: 'Idade', type: 'integer', required: true }
        ],
        stages: [
          {
            key: 'identificacao',
            title: 'Identificação',
            instructions: 'Pergunte especialidade e convênio do paciente.',
            fields: ['specialty', 'health_plan']
          },
          {
            key: 'confirmacao',
            title: 'Confirmação',
            instructions: 'Confirme idade e finalize.',
            fields: ['age_years']
          }
        ]
      }
    });
    expect(createWf.statusCode).toBe(201);
    const wfDef = createWf.json();
    expect(wfDef.stages).toHaveLength(2);
    expect(wfDef.targetDepartment).toBe('agendamento');

    // Verify stages & dynamic schema are injected into prompt builder
    const built = buildLlmMessages({
      conversationId: 'c-prompt',
      customerLocale: 'pt-BR',
      history: [{ role: 'customer', body: 'Quero consulta' }],
      workflowDefinition: wfDef
    });
    expect(built.messages[0]?.content).toContain('[identificacao]');
    expect(built.messages[0]?.content).toContain('health_plan');

    // 2. Reject SSRF/insecure ERP webhook destination URLs
    const ssrfRes = await app.inject({
      method: 'PUT',
      url: '/v1/admin/export-destination',
      headers: { cookie: adminCookieA },
      payload: {
        name: 'Metadata SSRF',
        target_url: 'http://169.254.169.254/latest/meta-data/'
      }
    });
    expect(ssrfRes.statusCode).toBe(422);

    // 3. Configure valid HTTPS ERP webhook destination with signing secret
    const secret = 'erp-hmac-secret-9988';
    const destRes = await app.inject({
      method: 'PUT',
      url: '/v1/admin/export-destination',
      headers: { cookie: adminCookieA },
      payload: {
        name: 'ERP Clínica',
        target_url: 'https://erp.clinica-a.example.com/webhooks/maia',
        signing_secret: secret,
        trigger_on_complete: true,
        trigger_on_handoff: false,
        enabled: true
      }
    });
    expect(destRes.statusCode).toBe(200);
    expect(destRes.json().destination.hasSigningSecret).toBe(true);
    expect(destRes.json().destination.signingSecret).toBeUndefined();

    // 4. Simulate customer completing all custom workflow fields (including a formula-like string to verify CSV safety)
    const mockLlm: LlmAdapter = {
      async generateReply(input) {
        return validateAndEvaluateAiOutput(
          JSON.stringify({
            intent: 'complete_triage',
            answer: 'Tudo anotado!',
            evidence_ids: [],
            fields: {
              specialty: '=HYPERLINK("evil")',
              health_plan: 'Unimed Nacional',
              age_years: 42
            },
            handoff_reason: null
          }),
          input.workflowDefinition?.fields
        );
      }
    };

    const capturedWebhooks: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const mockExportFetch = vi.fn<typeof fetch>(async (url, init) => {
      capturedWebhooks.push({
        url: String(url),
        headers: (init?.headers ?? {}) as Record<string, string>,
        body: String(init?.body ?? '')
      });
      return new Response(JSON.stringify({ imported: true }), { status: 200 });
    });

    const sim = new LocalSimulatorService(sqlite);
    sim.injectInbound(tenantA, {
      event_key: 'clin-evt-1',
      channel_external_number: '551177770001',
      contact_identity: { type: 'simulator_id', value: 'pac-1', display_name: 'João Paciente' },
      body: 'Quero cardiologia pela Unimed, tenho 42 anos'
    });

    const worker = new PollingWorker(sqlite, { llm: mockLlm, exportHttp: mockExportFetch });
    const tick = await worker.tickAsync();
    expect(tick).toMatchObject({ inboxProcessed: true, botEvaluated: true, outboxDispatched: true });

    // 5. Conversation was automatically routed to target_department='agendamento' and state='QUEUED'
    const conv = new ConversationRepository(sqlite).listByTenant(tenantA)[0]!;
    expect(conv.state).toBe('QUEUED');
    expect(conv.department).toBe('agendamento');

    // 6. ERP Webhook received signed HMAC-SHA256 payload
    expect(capturedWebhooks).toHaveLength(1);
    const wh = capturedWebhooks[0]!;
    expect(wh.url).toBe('https://erp.clinica-a.example.com/webhooks/maia');
    const expectedSig = `sha256=${createHmac('sha256', secret).update(wh.body).digest('hex')}`;
    expect(wh.headers['x-maia-signature-256']).toBe(expectedSig);
    expect(wh.headers['x-maia-event']).toBe('workflow.completed');
    const parsedWh = JSON.parse(wh.body);
    expect(parsedWh.data.schema_version).toBe('maia-connect.workflow-export.v1');
    expect(parsedWh.data.workflow.name).toBe('triagem_clinica');
    expect(parsedWh.data.collected_data).toEqual({
      specialty: '=HYPERLINK("evil")',
      health_plan: 'Unimed Nacional',
      age_years: 42
    });

    // 7. Single & batch JSON/CSV exports work and neutralize CSV formula injection
    const csvRes = await app.inject({
      method: 'GET',
      url: '/v1/workflows/exports?format=csv&state=COMPLETED',
      headers: { cookie: adminCookieA }
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    const csvBody = csvRes.body;
    expect(csvBody).toContain('specialty,health_plan,age_years');
    // Formula string must be neutralized with leading apostrophe
    expect(csvBody).toContain("'=HYPERLINK(");
    expect(csvBody).toContain('Unimed Nacional,42');

    // Already marked exported by webhook delivery -> only_unexported returns 0
    const unexportedRes = await app.inject({
      method: 'GET',
      url: '/v1/workflows/exports?format=json&only_unexported=true',
      headers: { cookie: adminCookieA }
    });
    expect(unexportedRes.statusCode).toBe(200);
    expect(unexportedRes.json().count).toBe(0);

    // 8. Cross-tenant export isolation: Tenant B sees zero records and gets 404 on Tenant A's conversation
    const crossBatch = await app.inject({
      method: 'GET',
      url: '/v1/workflows/exports?format=json',
      headers: { cookie: adminCookieB }
    });
    expect(crossBatch.statusCode).toBe(200);
    expect(crossBatch.json().count).toBe(0);

    const crossSingle = await app.inject({
      method: 'GET',
      url: `/v1/conversations/${conv.id}/export?format=json`,
      headers: { cookie: adminCookieB }
    });
    expect(crossSingle.statusCode).toBe(404);
  });
});
