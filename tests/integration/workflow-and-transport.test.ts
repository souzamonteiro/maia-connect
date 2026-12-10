import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChannelOutboundTransport, OutboundDispatchRequest } from '@maia/domain';
import { validateAndEvaluateAiOutput } from '@maia/llm';
import {
  ChannelRepository,
  ConversationRepository,
  runMigrations,
  SqliteDatabase,
  TenantRepository,
  WorkflowRepository
} from '@maia/persistence';
import { LocalSimulatorService } from '@maia/simulator';
import { PollingWorker, type LlmAdapter } from '../../apps/worker/src/worker.js';

describe('Configurable tenant workflows and channel transport port', () => {
  let tmpDir: string;
  let sqlite: SqliteDatabase;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'maia-wf-'));
    sqlite = new SqliteDatabase({ path: join(tmpDir, 'wf.sqlite') });
    runMigrations(sqlite);
  });

  afterEach(() => {
    sqlite.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('supports custom non-label tenant workflow with multi-turn field memory and auto-handoff', async () => {
    const tenants = new TenantRepository(sqlite);
    const channels = new ChannelRepository(sqlite);
    const workflows = new WorkflowRepository(sqlite);
    const convs = new ConversationRepository(sqlite);
    const sim = new LocalSimulatorService(sqlite);

    const clinic = tenants.create({ slug: 'clinica', name: 'Clínica Vida', automationEnabled: true });
    channels.create({
      tenantId: clinic.id,
      provider: 'simulator',
      externalAccount: 'sim-clinic',
      externalNumber: '551177776666'
    });

    const wfDef = workflows.createDefinition({
      tenantId: clinic.id,
      name: 'triagem_consulta',
      version: 1,
      systemPrompt: 'Assistente de clínica médica.',
      fields: [
        { key: 'specialty', label: 'Especialidade', type: 'string', required: true },
        { key: 'insurance', label: 'Convênio', type: 'string', required: true }
      ],
      completionMessage: 'Triagem concluída! Um atendente da clínica já vai confirmar seu horário.'
    });

    let turn = 0;
    const mockLlm: LlmAdapter = {
      async generateReply(input) {
        turn += 1;
        if (turn === 1) {
          expect(input.workflowDefinition?.name).toBe('triagem_consulta');
          return validateAndEvaluateAiOutput(
            JSON.stringify({
              intent: 'triage',
              answer: 'Qual é o seu convênio?',
              evidence_ids: [],
              fields: { specialty: 'Cardiologia', insurance: null },
              handoff_reason: null
            }),
            wfDef.fields
          );
        }
        // Turn 2: LLM sees previously collected specialty and only extracts insurance
        expect(input.collectedFields).toEqual({ specialty: 'Cardiologia', insurance: null });
        return validateAndEvaluateAiOutput(
          JSON.stringify({
            intent: 'triage',
            answer: 'Perfeito, dados completos.',
            evidence_ids: [],
            fields: { specialty: null, insurance: 'Unimed' },
            handoff_reason: null
          }),
          wfDef.fields
        );
      }
    };

    const worker = new PollingWorker(sqlite, { llm: mockLlm });

    sim.injectInbound(clinic.id, {
      event_key: 'clinic-1',
      channel_external_number: '551177776666',
      contact_identity: { type: 'simulator_id', value: 'pac-1' },
      body: 'Quero consulta de Cardiologia'
    });
    await worker.tickAsync();

    let conv = convs.listByTenant(clinic.id)[0]!;
    expect(conv.state).toBe('BOT');
    let inst = workflows.getInstanceByConversation(clinic.id, conv.id)!;
    expect(inst.fields).toEqual({ specialty: 'Cardiologia', insurance: null });
    expect(inst.state).toBe('COLLECTING');

    sim.injectInbound(clinic.id, {
      event_key: 'clinic-2',
      channel_external_number: '551177776666',
      contact_identity: { type: 'simulator_id', value: 'pac-1' },
      body: 'Meu convênio é Unimed'
    });
    await worker.tickAsync();

    conv = convs.listByTenant(clinic.id)[0]!;
    expect(conv.state).toBe('QUEUED');
    inst = workflows.getInstanceByConversation(clinic.id, conv.id)!;
    expect(inst.fields).toEqual({ specialty: 'Cardiologia', insurance: 'Unimed' });
    expect(inst.state).toBe('COMPLETED');
    const msgs = convs.listMessages(clinic.id, conv.id);
    expect(msgs[msgs.length - 1]!.body).toBe(
      'Triagem concluída! Um atendente da clínica já vai confirmar seu horário.'
    );
  });

  it('dispatches outbox through ChannelOutboundTransport registry without coupling to simulator', () => {
    const dispatched: OutboundDispatchRequest[] = [];
    const customTransport: ChannelOutboundTransport = {
      provider: 'simulator',
      dispatch(req) {
        dispatched.push(req);
        return { state: 'ACCEPTED', providerMessageId: 'custom-port-id' };
      }
    };

    const tenants = new TenantRepository(sqlite);
    const channels = new ChannelRepository(sqlite);
    const convs = new ConversationRepository(sqlite);
    const sim = new LocalSimulatorService(sqlite);

    const tenant = tenants.create({ slug: 'port', name: 'Port Test', automationEnabled: true });
    channels.create({
      tenantId: tenant.id,
      provider: 'simulator',
      externalAccount: 'sim-port',
      externalNumber: '551166665555'
    });
    sim.injectInbound(tenant.id, {
      event_key: 'port-1',
      channel_external_number: '551166665555',
      contact_identity: { type: 'simulator_id', value: 'cli-port' },
      body: 'Oi'
    });

    const worker = new PollingWorker(sqlite, { transports: [customTransport] });
    worker.tick();

    const conv = convs.listByTenant(tenant.id)[0]!;
    convs.enqueueBotReply({
      tenantId: tenant.id,
      conversationId: conv.id,
      expectedEpoch: 1,
      body: 'Resposta via porta'
    });
    worker.tick();

    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]!.provider).toBe('simulator');
  });
});
