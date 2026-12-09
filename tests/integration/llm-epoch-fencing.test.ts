import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ChannelRepository,
  ConversationRepository,
  runMigrations,
  SqliteDatabase,
  TenantRepository
} from '@maia/persistence';
import { LocalSimulatorService } from '@maia/simulator';
import { PollingWorker, type LlmAdapter } from '../../apps/worker/src/worker.js';

describe('LLM epoch fencing (T04) and unavailability fallback (T12)', () => {
  let tmpDir: string;
  let sqlite: SqliteDatabase;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'maia-llm-'));
    sqlite = new SqliteDatabase({ path: join(tmpDir, 'llm.sqlite') });
    runMigrations(sqlite);
  });

  afterEach(() => {
    sqlite.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('T04: discards stale bot reply when human handoff occurs during LLM inference', async () => {
    const tenants = new TenantRepository(sqlite);
    const channels = new ChannelRepository(sqlite);
    const convs = new ConversationRepository(sqlite);
    const sim = new LocalSimulatorService(sqlite);

    const tenant = tenants.create({ slug: 't04', name: 'T04', automationEnabled: true });
    channels.create({
      tenantId: tenant.id,
      provider: 'simulator',
      externalAccount: 'sim-t04',
      externalNumber: '551100000099'
    });

    sim.injectInbound(tenant.id, {
      event_key: 'evt-t04',
      channel_external_number: '551100000099',
      contact_identity: { type: 'simulator_id', value: 'cli-t04' },
      body: 'Olá'
    });

    const slowLlm: LlmAdapter = {
      async generateReply(input) {
        // Simulate human handoff happening concurrently before LLM finishes
        convs.transitionState({
          tenantId: tenant.id,
          conversationId: input.conversationId,
          expectedEpoch: 1,
          toState: 'QUEUED'
        });
        return {
          kind: 'reply',
          response: {
            intent: 'greet',
            answer: 'Resposta obsoleta do bot',
            evidence_ids: [],
            fields: {
              quantity: null,
              dimensions: null,
              application: null,
              temperature: null,
              finish: null,
              artwork: null,
              desired_deadline: null
            },
            handoff_reason: null
          }
        };
      }
    };

    const worker = new PollingWorker(sqlite, { llm: slowLlm });
    const res = await worker.tickAsync();
    expect(res.inboxProcessed).toBe(true);
    expect(res.botEvaluated).toBe(true);
    expect(res.outboxDispatched).toBe(false);

    const list = convs.listByTenant(tenant.id);
    expect(list[0]!.state).toBe('QUEUED');
    expect(list[0]!.epoch).toBe(2);
    const msgs = convs.listMessages(tenant.id, list[0]!.id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.actor).toBe('customer');
  });

  it('T12: routes to QUEUED when LLM is unavailable so human operation continues', async () => {
    const tenants = new TenantRepository(sqlite);
    const channels = new ChannelRepository(sqlite);
    const convs = new ConversationRepository(sqlite);
    const sim = new LocalSimulatorService(sqlite);

    const tenant = tenants.create({ slug: 't12', name: 'T12', automationEnabled: true });
    channels.create({
      tenantId: tenant.id,
      provider: 'simulator',
      externalAccount: 'sim-t12',
      externalNumber: '551100000088'
    });

    sim.injectInbound(tenant.id, {
      event_key: 'evt-t12',
      channel_external_number: '551100000088',
      contact_identity: { type: 'simulator_id', value: 'cli-t12' },
      body: 'Preciso de ajuda'
    });

    const downLlm: LlmAdapter = {
      async generateReply() {
        return { kind: 'handoff', reason: 'LLM_UNAVAILABLE' };
      }
    };

    const worker = new PollingWorker(sqlite, { llm: downLlm });
    await worker.tickAsync();

    const list = convs.listByTenant(tenant.id);
    expect(list[0]!.state).toBe('QUEUED');
    expect(list[0]!.epoch).toBe(2);
  });
});
