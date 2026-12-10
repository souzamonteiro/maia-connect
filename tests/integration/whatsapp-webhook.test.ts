import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ChannelRepository, runMigrations, SqliteDatabase, TenantRepository } from '@maia/persistence';
import { buildApp } from '../../apps/api/src/app.js';
import { PollingWorker } from '../../apps/worker/src/worker.js';

describe('WhatsApp webhook ingress', () => {
  const credentials = { appSecret: 'fixture-app-secret', verifyToken: 'fixture-verify-token' };
  const path = '/webhooks/whatsapp';
  let sqlite: SqliteDatabase;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let tenantId: string;
  let channelId: string;

  const text = {
    id: 'wamid.fixture',
    from: '5511999999999',
    timestamp: '1796932000',
    type: 'text',
    text: { body: 'Olá, gostaria de um orçamento.' }
  };

  function change(number: string, messages: unknown[] = [], statuses: unknown[] = []) {
    return { field: 'messages', value: { metadata: { phone_number_id: number }, messages, statuses } };
  }

  function envelope(...changes: ReturnType<typeof change>[]) {
    return { object: 'whatsapp_business_account', entry: [{ id: '1234', changes }] };
  }

  function sign(payload: string) {
    return 'sha256=' + createHmac('sha256', credentials.appSecret).update(payload).digest('hex');
  }

  function deliver(payload: string, signature = sign(payload)) {
    return app.inject({
      method: 'POST',
      url: path,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': signature },
      payload
    });
  }

  function count(table: 'inbox' | 'messages' | 'whatsapp_webhook_receipts') {
    return sqlite.db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get()?.total;
  }

  beforeEach(async () => {
    sqlite = new SqliteDatabase({ path: ':memory:' });
    runMigrations(sqlite);
    tenantId = new TenantRepository(sqlite).create({ slug: 'official-fixture', name: 'Fixture' }).id;
    channelId = new ChannelRepository(sqlite).create({
      tenantId, provider: 'whatsapp', externalAccount: '1234', externalNumber: '5678'
    }).id;
    app = await buildApp({ sqlite, whatsappMode: 'whatsapp', whatsappWebhook: credentials });
  });

  afterEach(async () => {
    await app.close();
    sqlite.close();
  });

  it('verifies a challenge and checks the exact bytes before parsing JSON', async () => {
    const query = {
      'hub.mode': 'subscribe',
      'hub.challenge': '001234',
      'hub.verify_token': credentials.verifyToken
    };
    const valid = await app.inject({ url: path, query });
    expect(valid.statusCode).toBe(200);
    expect(valid.body).toBe('001234');
    const denied = await app.inject({ url: path, query: { ...query, 'hub.verify_token': 'other' } });
    expect(denied.statusCode).toBe(403);
    expect(denied.json().code).toBe('WEBHOOK_VERIFICATION_FAILED');

    const payload = JSON.stringify(envelope(change('5678', [text])), null, 2);
    expect((await deliver(payload.trimEnd() + '\n', sign(payload))).statusCode).toBe(403);
    expect((await deliver('{', sign('other'))).statusCode).toBe(403);
    expect((await deliver('{')).statusCode).toBe(422);
    expect(count('inbox')).toBe(0);
    expect((await deliver(payload)).statusCode).toBe(200);
    expect(count('inbox')).toBe(1);
  });

  it('deduplicates 100 redeliveries and isolates unrouted and unsupported changes', async () => {
    const unrelatedTenant = new TenantRepository(sqlite).create({ slug: 'other-fixture', name: 'Other' });
    new ChannelRepository(sqlite).create({
      tenantId: unrelatedTenant.id, provider: 'whatsapp', externalAccount: '9999', externalNumber: '9990'
    });

    const payload = JSON.stringify(envelope(
      change('5678', [text, { ...text, id: 'wamid.media', type: 'image' }], [
        { id: 'wamid.outbound', status: 'read', timestamp: '1796932001' }
      ]),
      change('9990', [{ ...text, id: 'wamid.unrouted' }])
    ));
    for (let i = 0; i < 100; i++) {
      expect((await deliver(payload)).statusCode).toBe(200);
    }
    expect(count('inbox')).toBe(3);
    expect(count('whatsapp_webhook_receipts')).toBe(1);
    expect(sqlite.db.prepare('SELECT unrouted_count FROM whatsapp_webhook_receipts').get()?.unrouted_count).toBe(1);
    const rows = sqlite.db.prepare('SELECT tenant_id, state, payload_json FROM inbox ORDER BY event_key').all();
    expect(rows.every((row) => row.tenant_id === tenantId)).toBe(true);
    expect(rows.map((row) => row.state)).toEqual(['PENDING', 'PENDING', 'QUARANTINED']);
    expect(JSON.parse(String(rows[0]?.payload_json))).toMatchObject({
      channelId, kind: 'text', body: text.text.body
    });
    expect(JSON.parse(String(rows[2]?.payload_json))).toEqual({ channelId, kind: 'unsupported' });

    // A distinct delivery with an overlapping event must not enqueue it again.
    expect((await deliver(JSON.stringify(envelope(change('5678', [text]))))).statusCode).toBe(200);
    expect(count('inbox')).toBe(3);
    expect(await new PollingWorker(sqlite).tickAsync()).toMatchObject({ inboxProcessed: false });
    expect(count('messages')).toBe(0);
  });

  it('rolls back the full delivery when persistence fails and accepts its retry', async () => {
    sqlite.db.exec(`
      CREATE TRIGGER fixture_receipt_failure BEFORE INSERT ON whatsapp_webhook_receipts
      BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;
    `);
    const payload = JSON.stringify(envelope(change('5678', [text])));
    expect((await deliver(payload)).statusCode).toBe(500);
    expect(count('inbox')).toBe(0);
    expect(count('whatsapp_webhook_receipts')).toBe(0);
    sqlite.db.exec('DROP TRIGGER fixture_receipt_failure');
    expect((await deliver(payload)).statusCode).toBe(200);
    expect(count('inbox')).toBe(1);
    expect(count('whatsapp_webhook_receipts')).toBe(1);
  });

  it('enforces the body limit and leaves the webhook disabled in simulator mode', async () => {
    const oversized = ' '.repeat(1024 * 1024 + 1);
    expect((await deliver(oversized)).statusCode).toBe(413);
    expect(count('inbox')).toBe(0);
    const simulator = await buildApp({ sqlite });
    try {
      expect((await simulator.inject({ url: path })).statusCode).toBe(404);
    } finally {
      await simulator.close();
    }
  });
});
