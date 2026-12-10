import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IdentityService } from '@maia/identity';
import {
  ChannelRepository,
  InboxOutboxRepository,
  runMigrations,
  SqliteDatabase,
  TenantRepository
} from '@maia/persistence';
import { LocalSimulatorService } from '@maia/simulator';
import { buildApp, SESSION_COOKIE_NAME } from '../../apps/api/src/app.js';
import { PollingWorker } from '../../apps/worker/src/worker.js';

describe('Simulator deduplication, concurrency, and epoch fencing', () => {
  let tmpDir: string;
  let sqlite: SqliteDatabase;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'maia-sim-'));
    sqlite = new SqliteDatabase({ path: join(tmpDir, 'sim.sqlite') });
    runMigrations(sqlite);
  });

  afterEach(() => {
    sqlite.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('deduplicates 100 identical simulator events and serializes competing claims', async () => {
    const tenants = new TenantRepository(sqlite);
    const channels = new ChannelRepository(sqlite);
    const identity = new IdentityService(sqlite);

    const tenant = tenants.create({ slug: 'piloto', name: 'Piloto Etiquetas', automationEnabled: true });
    channels.create({
      tenantId: tenant.id,
      provider: 'simulator',
      externalAccount: 'sim-acc',
      externalNumber: '551188887777',
      secretRef: 'internal-ref'
    });

    const att1 = await identity.createUser({
      email: 'att1@piloto.test',
      displayName: 'Atendente 1',
      password: 'PasswordStr0ng!'
    });
    identity.addMembership({ tenantId: tenant.id, userId: att1.id, role: 'attendant' });

    const att2 = await identity.createUser({
      email: 'att2@piloto.test',
      displayName: 'Atendente 2',
      password: 'PasswordStr0ng!'
    });
    identity.addMembership({ tenantId: tenant.id, userId: att2.id, role: 'attendant' });

    const app = await buildApp({ sqlite, whatsappMode: 'simulator' });
    const worker = new PollingWorker(sqlite);

    const login1 = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'att1@piloto.test', password: 'PasswordStr0ng!', tenant_slug: 'piloto' }
    });
    const cookie1 = login1.cookies.find((c) => c.name === SESSION_COOKIE_NAME)!.value;

    const login2 = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'att2@piloto.test', password: 'PasswordStr0ng!', tenant_slug: 'piloto' }
    });
    const cookie2 = login2.cookies.find((c) => c.name === SESSION_COOKIE_NAME)!.value;

    // T01: 100 repeated events -> 1 message
    for (let i = 0; i < 100; i++) {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/simulator/inbound',
        cookies: { [SESSION_COOKIE_NAME]: cookie1 },
        payload: {
          event_key: 'dup-key-100',
          channel_external_number: '551188887777',
          contact_identity: { type: 'simulator_id', value: 'cli-100' },
          body: 'Orçamento de 5000 rótulos'
        }
      });
      expect(res.statusCode).toBe(i === 0 ? 202 : 200);
    }

    expect(worker.tick().inboxProcessed).toBe(true);
    expect(worker.tick().inboxProcessed).toBe(false);

    const convList = (
      await app.inject({
        method: 'GET',
        url: '/v1/conversations',
        cookies: { [SESSION_COOKIE_NAME]: cookie1 }
      })
    ).json().items as Array<{ id: string; state: string; epoch: number }>;
    expect(convList).toHaveLength(1);
    const conv = convList[0]!;
    expect(conv.state).toBe('BOT');
    expect(conv.epoch).toBe(1);

    // Handoff BOT -> QUEUED (epoch 1 -> 2)
    const handoff = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${conv.id}/handoff`,
      cookies: { [SESSION_COOKIE_NAME]: cookie1 },
      headers: { 'idempotency-key': 'handoff-1' },
      payload: { expected_epoch: 1 }
    });
    expect(handoff.statusCode).toBe(200);
    expect(handoff.json().epoch).toBe(2);

    // T03: Two attendants try to claim with expected_epoch 2
    const [claim1, claim2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/v1/conversations/${conv.id}/claim`,
        cookies: { [SESSION_COOKIE_NAME]: cookie1 },
        headers: { 'idempotency-key': 'shared-claim-key' },
        payload: { expected_epoch: 2 }
      }),
      app.inject({
        method: 'POST',
        url: `/v1/conversations/${conv.id}/claim`,
        cookies: { [SESSION_COOKIE_NAME]: cookie2 },
        headers: { 'idempotency-key': 'shared-claim-key' },
        payload: { expected_epoch: 2 }
      })
    ]);

    const statuses = [claim1.statusCode, claim2.statusCode].sort();
    expect(statuses).toEqual([200, 409]);

    const winnerCookie = claim1.statusCode === 200 ? cookie1 : cookie2;

    const losingCookie = claim1.statusCode === 200 ? cookie2 : cookie1;
    const release = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${conv.id}/release`,
      cookies: { [SESSION_COOKIE_NAME]: losingCookie },
      headers: { 'idempotency-key': 'release-1' },
      payload: { expected_epoch: 3 }
    });
    expect(release.statusCode).toBe(409);
    expect(release.json().code).toBe('NOT_ASSIGNED_OPERATOR');

    const channelList = await app.inject({
      url: '/v1/channels',
      cookies: { [SESSION_COOKIE_NAME]: winnerCookie }
    });
    expect(channelList.json().items[0]).not.toHaveProperty('secretRef');

    // Send manual message idempotently
    const send1 = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${conv.id}/messages`,
      cookies: { [SESSION_COOKIE_NAME]: winnerCookie },
      headers: { 'idempotency-key': 'msg-req-1' },
      payload: { body: 'Olá! Vou assumir seu orçamento.' }
    });
    expect(send1.statusCode).toBe(201);

    const sendDup = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${conv.id}/messages`,
      cookies: { [SESSION_COOKIE_NAME]: winnerCookie },
      headers: { 'idempotency-key': 'msg-req-1' },
      payload: { body: 'Olá! Vou assumir seu orçamento.' }
    });
    expect(sendDup.statusCode).toBe(200);
    expect(sendDup.json().deduplicated).toBe(true);

    const foreignReplay = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${conv.id}/messages`,
      cookies: { [SESSION_COOKIE_NAME]: losingCookie },
      headers: { 'idempotency-key': 'msg-req-1' },
      payload: { body: 'Olá! Vou assumir seu orçamento.' }
    });
    expect(foreignReplay.statusCode).toBe(409);
    expect(foreignReplay.json().code).toBe('IDEMPOTENCY_CONFLICT');

    // T11: Simulate a worker stopping after claiming the send, before dispatch.
    const expired = new InboxOutboxRepository(sqlite).claimNextOutbox('stopped-worker', 0);
    expect(expired?.state).toBe('SENDING');

    const reopened = new SqliteDatabase({ path: join(tmpDir, 'sim.sqlite') });
    try {
      expect(new PollingWorker(reopened).tick().outboxDispatched).toBe(true);
      expect(new PollingWorker(reopened).tick().outboxDispatched).toBe(false);
    } finally {
      reopened.close();
    }
    const outboxRes = await app.inject({
      method: 'GET',
      url: '/v1/simulator/outbox',
      cookies: { [SESSION_COOKIE_NAME]: winnerCookie }
    });
    expect(outboxRes.json().items[0].state).toBe('ACCEPTED');

    // T04 / T06: Ambiguous timeout & stale epoch cancellation
    const inboxOutbox = new InboxOutboxRepository(sqlite);
    const sim = new LocalSimulatorService(sqlite);
    const send2 = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${conv.id}/messages`,
      cookies: { [SESSION_COOKIE_NAME]: winnerCookie },
      headers: { 'idempotency-key': 'msg-req-2' },
      payload: { body: 'Segunda mensagem' }
    });
    expect(send2.statusCode).toBe(201);

    const claimedOutbox = inboxOutbox.claimNextOutbox('test-worker')!;
    const ambiguous = sim.dispatchOutboxItem(claimedOutbox, { simulateAmbiguousTimeout: true });
    expect(ambiguous.state).toBe('UNKNOWN');
    expect(sim.dispatchOutboxItem(claimedOutbox)).toEqual(ambiguous);
    expect(runMigrations(sqlite)).toEqual([]);

    await app.close();
  });
});
