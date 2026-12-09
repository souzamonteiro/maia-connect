import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IdentityService } from '@maia/identity';
import {
  AuditRepository,
  ChannelRepository,
  ContactRepository,
  runMigrations,
  SqliteDatabase,
  TenantRepository
} from '@maia/persistence';
import { buildApp, SESSION_COOKIE_NAME } from '../../apps/api/src/app.js';
import { PollingWorker } from '../../apps/worker/src/worker.js';

describe('Multi-tenant isolation, identity, and RBAC (SQLite)', () => {
  let tmpDir: string;
  let sqlite: SqliteDatabase;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'maia-test-'));
    sqlite = new SqliteDatabase({ path: join(tmpDir, 'test.sqlite') });
    runMigrations(sqlite);
  });

  afterEach(() => {
    sqlite.close();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it('isolates tenants across API, simulator, and contacts', async () => {
    const tenants = new TenantRepository(sqlite);
    const channels = new ChannelRepository(sqlite);
    const identity = new IdentityService(sqlite);

    const tenantA = tenants.create({ slug: 'empresa-a', name: 'Empresa A', automationEnabled: false });
    const tenantB = tenants.create({ slug: 'empresa-b', name: 'Empresa B', automationEnabled: false });

    channels.create({
      tenantId: tenantA.id,
      provider: 'simulator',
      externalAccount: 'sim-acc-a',
      externalNumber: '551100000001'
    });
    channels.create({
      tenantId: tenantB.id,
      provider: 'simulator',
      externalAccount: 'sim-acc-b',
      externalNumber: '551100000002'
    });

    const userA = await identity.createUser({
      email: 'alice@a.test',
      displayName: 'Alice A',
      password: 'PasswordStr0ng!'
    });
    identity.addMembership({ tenantId: tenantA.id, userId: userA.id, role: 'attendant' });

    const userB = await identity.createUser({
      email: 'bob@b.test',
      displayName: 'Bob B',
      password: 'PasswordStr0ng!'
    });
    identity.addMembership({ tenantId: tenantB.id, userId: userB.id, role: 'admin' });

    const auditorA = await identity.createUser({
      email: 'auditor@a.test',
      displayName: 'Auditor A',
      password: 'PasswordStr0ng!'
    });
    identity.addMembership({ tenantId: tenantA.id, userId: auditorA.id, role: 'auditor' });

    const app = await buildApp({ sqlite, whatsappMode: 'simulator' });
    const worker = new PollingWorker(sqlite);

    // Login Alice (Tenant A)
    const loginA = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'alice@a.test', password: 'PasswordStr0ng!', tenant_slug: 'empresa-a' }
    });
    expect(loginA.statusCode).toBe(200);
    const cookieA = loginA.cookies.find((c) => c.name === SESSION_COOKIE_NAME)!;
    expect(cookieA.httpOnly).toBe(true);

    // Login Bob (Tenant B)
    const loginB = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'bob@b.test', password: 'PasswordStr0ng!', tenant_slug: 'empresa-b' }
    });
    expect(loginB.statusCode).toBe(200);
    const cookieB = loginB.cookies.find((c) => c.name === SESSION_COOKIE_NAME)!;

    // Alice injects simulator event into Tenant A's channel
    const simRes = await app.inject({
      method: 'POST',
      url: '/v1/simulator/inbound',
      cookies: { [SESSION_COOKIE_NAME]: cookieA.value },
      payload: {
        event_key: 'sim-evt-1',
        channel_external_number: '551100000001',
        contact_identity: { type: 'simulator_id', value: 'cust-1', display_name: 'Maria' },
        body: 'Preciso de etiquetas térmicas'
      }
    });
    expect(simRes.statusCode).toBe(202);
    worker.tick();

    // Alice sees 1 conversation
    const convsA = await app.inject({
      method: 'GET',
      url: '/v1/conversations',
      cookies: { [SESSION_COOKIE_NAME]: cookieA.value }
    });
    expect(convsA.statusCode).toBe(200);
    const listA = convsA.json().items as Array<{ id: string }>;
    expect(listA).toHaveLength(1);
    const convIdA = listA[0]!.id;

    // Bob (Tenant B) sees 0 conversations, gets 404 on Tenant A's messages and claim
    const convsB = await app.inject({
      method: 'GET',
      url: '/v1/conversations',
      cookies: { [SESSION_COOKIE_NAME]: cookieB.value }
    });
    expect(convsB.json().items).toHaveLength(0);

    const msgsB = await app.inject({
      method: 'GET',
      url: `/v1/conversations/${convIdA}/messages`,
      cookies: { [SESSION_COOKIE_NAME]: cookieB.value }
    });
    expect(msgsB.statusCode).toBe(404);

    const claimB = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${convIdA}/claim`,
      cookies: { [SESSION_COOKIE_NAME]: cookieB.value },
      headers: { 'idempotency-key': 'cross-tenant-claim' },
      payload: { expected_epoch: 1 }
    });
    expect(claimB.statusCode).toBe(404);

    // Bob cannot inject into Tenant A's simulator channel
    const crossInject = await app.inject({
      method: 'POST',
      url: '/v1/simulator/inbound',
      cookies: { [SESSION_COOKIE_NAME]: cookieB.value },
      payload: {
        event_key: 'sim-evt-cross',
        channel_external_number: '551100000001',
        contact_identity: { type: 'simulator_id', value: 'cust-x' },
        body: 'Tentativa cruzada'
      }
    });
    expect(crossInject.statusCode).toBe(404);

    // Auditor RBAC check
    const loginAud = await app.inject({
      method: 'POST',
      url: '/v1/auth/login',
      payload: { email: 'auditor@a.test', password: 'PasswordStr0ng!', tenant_slug: 'empresa-a' }
    });
    const cookieAud = loginAud.cookies.find((c) => c.name === SESSION_COOKIE_NAME)!;

    const audConv = await app.inject({
      method: 'GET',
      url: '/v1/conversations',
      cookies: { [SESSION_COOKIE_NAME]: cookieAud.value }
    });
    expect(audConv.statusCode).toBe(403);

    const audLogs = await app.inject({
      method: 'GET',
      url: '/v1/audit',
      cookies: { [SESSION_COOKIE_NAME]: cookieAud.value }
    });
    expect(audLogs.statusCode).toBe(200);
    expect(audLogs.json().items.length).toBeGreaterThan(0);

    // Logout revokes session
    await app.inject({
      method: 'POST',
      url: '/v1/auth/logout',
      cookies: { [SESSION_COOKIE_NAME]: cookieA.value }
    });
    const afterLogout = await app.inject({
      method: 'GET',
      url: '/v1/auth/me',
      cookies: { [SESSION_COOKIE_NAME]: cookieA.value }
    });
    expect(afterLogout.statusCode).toBe(401);

    await app.close();
  });

  it('never merges contacts by display_name alone and keeps audit_logs append-only', () => {
    const tenants = new TenantRepository(sqlite);
    const contacts = new ContactRepository(sqlite);
    const tenant = tenants.create({ slug: 'etiquetas', name: 'Etiquetas' });

    const c1 = contacts.findOrCreateByIdentity({
      tenantId: tenant.id,
      provider: 'simulator',
      scope: 'sim-1',
      type: 'simulator_id',
      value: 'id-1',
      displayName: 'João Silva'
    });
    const c2 = contacts.findOrCreateByIdentity({
      tenantId: tenant.id,
      provider: 'simulator',
      scope: 'sim-1',
      type: 'simulator_id',
      value: 'id-2',
      displayName: 'João Silva'
    });
    expect(c1.contact.id).not.toBe(c2.contact.id);

    const c1Again = contacts.findOrCreateByIdentity({
      tenantId: tenant.id,
      provider: 'simulator',
      scope: 'sim-1',
      type: 'simulator_id',
      value: 'id-1',
      displayName: 'João Silva'
    });
    expect(c1Again.contact.id).toBe(c1.contact.id);
    expect(c1Again.created).toBe(false);

    // Audit log append-only trigger check
    const audit = new AuditRepository(sqlite);
    audit.append({
      tenantId: tenant.id,
      actorUserId: null,
      action: 'test:event',
      resourceType: 'test',
      resourceId: null,
      result: 'success',
      correlationId: 'corr-1'
    });
    expect(() =>
      sqlite.db.prepare(`DELETE FROM audit_logs`).run()
    ).toThrow(/append-only/);
    expect(() =>
      sqlite.db.prepare(`UPDATE audit_logs SET action = 'tampered'`).run()
    ).toThrow(/append-only/);
  });
});
