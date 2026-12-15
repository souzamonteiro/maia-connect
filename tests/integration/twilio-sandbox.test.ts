import { createHmac } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChannelRepository, ConversationRepository, runMigrations, SqliteDatabase, TenantRepository } from '@maia/persistence';
import { IdentityService } from '@maia/identity';
import { validateAndEvaluateAiOutput } from '@maia/llm';
import { inboundPath, statusPath, TwilioSandboxTransport } from '@maia/twilio';
import { buildApp } from '../../apps/api/src/app.js';
import { PollingWorker, type LlmAdapter } from '../../apps/worker/src/worker.js';

describe('Twilio WhatsApp Sandbox', () => {
  const config = {
    accountSid: 'AC' + '0'.repeat(32), authToken: 'fixture-token',
    sender: '+14155550100', publicOrigin: 'https://staging.example.test'
  };
  const from = 'whatsapp:+14155550101';
  const to = 'whatsapp:' + config.sender;
  const inboundSid = 'SM' + '1'.repeat(32);
  const outboundSid = 'SM' + '2'.repeat(32);
  const form = { AccountSid: config.accountSid, To: to, From: from, MessageSid: inboundSid, Body: 'Olá', NumMedia: '0' };
  let sqlite: SqliteDatabase;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let tenantId: string;
  let userId: string;

  function deliver(path: string, payload: Record<string, string>, origin = config.publicOrigin) {
    const input = origin + path + Object.keys(payload).sort().map((key) => key + payload[key]).join('');
    const signature = createHmac('sha1', config.authToken).update(input).digest('base64');
    return app.inject({
      method: 'POST', url: path,
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-twilio-signature': signature },
      payload: new URLSearchParams(payload).toString()
    });
  }

  function setupHttp(date: Date, send: () => Promise<Response> = async () => Response.json({ sid: outboundSid }, { status: 201 })) {
    return vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toContain('https://api.twilio.com/2010-04-01/Accounts/' + config.accountSid);
      if (init?.method === 'POST') return send();
      return Response.json({
        sid: inboundSid, account_sid: config.accountSid, direction: 'inbound',
        from, to, date_created: date.toUTCString()
      });
    });
  }

  async function queueReply(http: typeof fetch) {
    const worker = new PollingWorker(sqlite, { transports: [new TwilioSandboxTransport(sqlite, config, http)] });
    expect(await worker.tickAsync()).toMatchObject({ inboxProcessed: true });
    const repo = new ConversationRepository(sqlite);
    const conversation = repo.listByTenant(tenantId)[0]!;
    expect(conversation.state).toBe('QUEUED');
    const claimed = repo.transitionState({
      tenantId, conversationId: conversation.id, expectedEpoch: conversation.epoch, toState: 'HUMAN', assignedUserId: userId
    });
    const { message } = repo.sendManualMessage({
      tenantId, conversationId: claimed.id, userId, clientRequestId: 'reply-fixture', body: 'Resposta'
    });
    return { worker, repo, claimed, message };
  }

  beforeEach(async () => {
    sqlite = new SqliteDatabase({ path: ':memory:' });
    runMigrations(sqlite);
    tenantId = new TenantRepository(sqlite).create({ slug: 'fixture', name: 'Fixture' }).id;
    new ChannelRepository(sqlite).create({
      tenantId, provider: 'whatsapp', transport: 'twilio', externalAccount: config.accountSid, externalNumber: config.sender
    });
    const identity = new IdentityService(sqlite);
    userId = (await identity.createUser({ email: 'twilio@fixture.test', displayName: 'Fixture', password: 'FakeFixturePassword123!' })).id;
    identity.addMembership({ tenantId, userId, role: 'attendant' });
    app = await buildApp({ sqlite, whatsappMode: 'twilio', twilio: config });
  });

  afterEach(async () => {
    await app.close();
    sqlite.close();
  });

  it('verifies the public URL, rejects other routes, and acknowledges repeat delivery only once', async () => {
    expect((await deliver(inboundPath, form, 'https://wrong.example.test')).statusCode).toBe(403);
    expect((await deliver(inboundPath, { ...form, AccountSid: 'AC' + 'a'.repeat(32) })).statusCode).toBe(403);
    expect((await deliver(inboundPath, { ...form, To: 'whatsapp:+14155550199' })).statusCode).toBe(403);
    for (let i = 0; i < 100; i++) {
      const response = await deliver(inboundPath, form);
      expect(response.statusCode).toBe(200);
      expect(response.body).toBe('<Response/>');
    }
    expect(sqlite.db.prepare('SELECT COUNT(*) AS count FROM inbox').get()?.count).toBe(1);
    expect((await new PollingWorker(sqlite).tickAsync()).inboxProcessed).toBe(false);
    expect((await deliver(inboundPath, { ...form, MessageSid: 'MM' + '3'.repeat(32), NumMedia: '1' })).statusCode).toBe(200);
    expect(sqlite.db.prepare("SELECT state FROM inbox WHERE provider = 'twilio' AND state = 'QUARANTINED'").get()?.state)
      .toBe('QUARANTINED');
  });

  it('replies inside the provider window and keeps delivery status monotonic', async () => {
    expect((await deliver(inboundPath, form)).statusCode).toBe(200);
    const http = setupHttp(new Date(Date.now() - 60_000));
    const { worker, repo, claimed } = await queueReply(http);
    expect((await worker.tickAsync()).outboxDispatched).toBe(true);
    expect(http).toHaveBeenCalledTimes(2);
    const options = http.mock.calls[1]![1]!;
    const body = options.body as URLSearchParams;
    expect(body.get('From')).toBe(to);
    expect(body.get('To')).toBe(from);
    expect(body.get('Body')).toBe('Resposta');
    const callback = new URL(body.get('StatusCallback')!);
    const statusForm = { AccountSid: config.accountSid, From: to, To: from, MessageSid: outboundSid, MessageStatus: 'read' };
    expect((await deliver(callback.pathname + callback.search, { ...statusForm, To: 'whatsapp:+14155550199' })).statusCode).toBe(204);
    expect(repo.listMessages(tenantId, claimed.id).at(-1)?.delivery?.status).toBe('queued');
    expect((await deliver(callback.pathname + callback.search, {
      ...statusForm, MessageStatus: 'delivered', EventType: 'READ'
    })).statusCode).toBe(204);
    for (const status of ['sent', 'failed']) {
      expect((await deliver(callback.pathname + callback.search, { ...statusForm, MessageStatus: status })).statusCode).toBe(204);
    }
    expect(repo.listMessages(tenantId, claimed.id).at(-1)).toMatchObject({
      providerMessageId: outboundSid, delivery: { state: 'ACCEPTED', status: 'read', failed: true }
    });
  });

  it('blocks a delayed inbound event outside the 24-hour window', async () => {
    await deliver(inboundPath, form);
    const http = setupHttp(new Date(Date.now() - 86_400_000));
    const { worker, repo, claimed } = await queueReply(http);
    await worker.tickAsync();
    expect(http).toHaveBeenCalledTimes(1);
    expect(repo.listMessages(tenantId, claimed.id).at(-1)?.delivery).toMatchObject({
      state: 'CANCELLED', errorCode: 'TWILIO_WINDOW_CLOSED'
    });
  });

  it('fences a queued send when the operator releases the conversation during the lookup', async () => {
    await deliver(inboundPath, form);
    const response = setupHttp(new Date(Date.now() - 60_000));
    let releaseLookup!: () => void;
    let enteredLookup!: () => void;
    const barrier = new Promise<void>((resolve) => { releaseLookup = resolve; });
    const entered = new Promise<void>((resolve) => { enteredLookup = resolve; });
    const http = vi.fn<typeof fetch>(async (url, init) => {
      enteredLookup();
      await barrier;
      return response(url, init);
    });
    const { worker, repo, claimed } = await queueReply(http);
    const tick = worker.tickAsync();
    await entered;
    try {
      repo.transitionState({
        tenantId, conversationId: claimed.id, expectedEpoch: claimed.epoch, toState: 'QUEUED', actorUserId: userId
      });
    } finally {
      releaseLookup();
    }
    await tick;
    expect(http).toHaveBeenCalledTimes(1);
    expect(repo.listMessages(tenantId, claimed.id).at(-1)?.delivery).toMatchObject({
      state: 'CANCELLED', errorCode: 'TWILIO_ROUTE_OR_EPOCH_CHANGED'
    });
  });

  it('keeps an ambiguous send UNKNOWN without retry and reconciles a signed callback', async () => {
    await deliver(inboundPath, form);
    const http = setupHttp(new Date(Date.now() - 60_000), async () => { throw new Error('fixture timeout'); });
    const { worker, repo, claimed } = await queueReply(http);
    await worker.tickAsync();
    expect(repo.listMessages(tenantId, claimed.id).at(-1)?.delivery?.state).toBe('UNKNOWN');
    expect((await worker.tickAsync()).outboxDispatched).toBe(false);
    expect(http).toHaveBeenCalledTimes(2);
    const callback = new URL((http.mock.calls[1]![1]!.body as URLSearchParams).get('StatusCallback')!);
    expect((await deliver(statusPath + callback.search, {
      AccountSid: config.accountSid, From: to, To: from, MessageSid: outboundSid, MessageStatus: 'delivered'
    })).statusCode).toBe(204);
    expect(repo.listMessages(tenantId, claimed.id).at(-1)?.delivery).toMatchObject({ state: 'ACCEPTED', status: 'delivered' });
  });

  it('starts in BOT state and dispatches LLM replies when tenant automation is enabled', async () => {
    sqlite.db.prepare('UPDATE tenants SET automation_enabled = 1 WHERE id = ?').run(tenantId);
    expect((await deliver(inboundPath, form)).statusCode).toBe(200);
    const http = setupHttp(new Date(Date.now() - 60_000));
    const mockLlm: LlmAdapter = {
      async generateReply() {
        return validateAndEvaluateAiOutput(
          JSON.stringify({
            intent: 'greet',
            answer: 'Olá! Como posso ajudar no seu orçamento?',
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
          })
        );
      }
    };
    const worker = new PollingWorker(sqlite, {
      llm: mockLlm,
      transports: [new TwilioSandboxTransport(sqlite, config, http)]
    });
    const tick = await worker.tickAsync();
    expect(tick).toMatchObject({ inboxProcessed: true, botEvaluated: true, outboxDispatched: true });

    const repo = new ConversationRepository(sqlite);
    const conv = repo.listByTenant(tenantId)[0]!;
    expect(conv.state).toBe('BOT');
    const lastMsg = repo.listMessages(tenantId, conv.id).at(-1)!;
    expect(lastMsg).toMatchObject({
      actor: 'bot',
      body: 'Olá! Como posso ajudar no seu orçamento?',
      providerMessageId: outboundSid,
      delivery: { state: 'ACCEPTED', status: 'queued' }
    });
  });
});
