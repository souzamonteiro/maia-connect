import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IdentityService } from '@maia/identity';
import { MediaPipelineService, type MalwareScanner, type MalwareScanResult } from '@maia/media';
import {
  ChannelRepository,
  InboxOutboxRepository,
  runMigrations,
  SqliteDatabase,
  TenantRepository
} from '@maia/persistence';
import { LocalSimulatorService } from '@maia/simulator';
import { buildApp } from '../../apps/api/src/app.js';

describe('T10 Media & Attachment Pipeline: magic bytes, ClamAV fail-closed, quarantine, and signed URLs', () => {
  let workDir: string;
  let sqlite: SqliteDatabase;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let scannerVerdict: MalwareScanResult;
  let tenantA: string;
  let tenantB: string;
  let convIdA: string;
  let cookieA: string;
  let cookieB: string;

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
    workDir = mkdtempSync(join(tmpdir(), 'maia-connect-t10-'));
    sqlite = new SqliteDatabase({ path: ':memory:' });
    runMigrations(sqlite);

    const tenants = new TenantRepository(sqlite);
    const channels = new ChannelRepository(sqlite);
    const inboxOutbox = new InboxOutboxRepository(sqlite);
    const identity = new IdentityService(sqlite);
    const sim = new LocalSimulatorService(sqlite);

    tenantA = tenants.create({ slug: 'media-a', name: 'Media A', automationEnabled: false }).id;
    tenantB = tenants.create({ slug: 'media-b', name: 'Media B', automationEnabled: false }).id;

    channels.create({
      tenantId: tenantA,
      provider: 'simulator',
      externalAccount: 'sim-media-a',
      externalNumber: '551188880001'
    });

    const pwd = 'MediaTestPassword123!';
    const userA = await identity.createUser({ email: 'att@media-a.test', displayName: 'Att A', password: pwd });
    const userB = await identity.createUser({ email: 'att@media-b.test', displayName: 'Att B', password: pwd });
    identity.addMembership({ tenantId: tenantA, userId: userA.id, role: 'attendant' });
    identity.addMembership({ tenantId: tenantB, userId: userB.id, role: 'attendant' });

    sim.injectInbound(tenantA, {
      event_key: 'media-evt-1',
      channel_external_number: '551188880001',
      contact_identity: { type: 'simulator_id', value: 'cli-media-1', display_name: 'Arte Cliente' },
      body: 'Segue a arte da etiqueta'
    });
    const claimed = inboxOutbox.claimNextInbox('w-media', 'simulator')!;
    convIdA = sim.processInboxItem(claimed).conversationId;

    scannerVerdict = { status: 'CLEAN', signature: null, detail: 'stream: OK' };
    const stubScanner: MalwareScanner = {
      async scan() {
        return scannerVerdict;
      }
    };

    const mediaService = new MediaPipelineService(sqlite, {
      storageDir: join(workDir, 'storage'),
      signingSecret: 't10-test-signing-secret-xyz',
      maxBytes: 1024 * 64,
      signedUrlTtlSeconds: 60,
      scanner: stubScanner
    });

    app = await buildApp({
      sqlite,
      whatsappMode: 'simulator',
      mediaService
    });

    cookieA = await login('media-a', 'att@media-a.test', pwd);
    cookieB = await login('media-b', 'att@media-b.test', pwd);
  });

  afterEach(async () => {
    await app.close();
    sqlite.close();
    rmSync(workDir, { recursive: true, force: true });
  });

  it('allows clean PDF via short-lived signed URL with security headers and denies cross-tenant & tampered tokens', async () => {
    const pdfBytes = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'utf8');

    const upload = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${convIdA}/media`,
      headers: { cookie: cookieA },
      payload: {
        filename: 'arte-etiqueta-50x30.pdf',
        declared_mime: 'application/pdf',
        content_base64: pdfBytes.toString('base64')
      }
    });
    expect(upload.statusCode).toBe(201);
    const att = upload.json().item;
    expect(att.scanStatus).toBe('CLEAN');
    expect(att.detectedMime).toBe('application/pdf');

    // Tenant B cannot request a signed URL for Tenant A's attachment
    const crossUrl = await app.inject({
      method: 'POST',
      url: `/v1/media/${att.id}/signed-url`,
      headers: { cookie: cookieB },
      payload: {}
    });
    expect(crossUrl.statusCode).toBe(404);

    // Tenant A gets short-lived signed URL and downloads clean bytes
    const signedRes = await app.inject({
      method: 'POST',
      url: `/v1/media/${att.id}/signed-url`,
      headers: { cookie: cookieA },
      payload: {}
    });
    expect(signedRes.statusCode).toBe(200);
    const { url } = signedRes.json();

    const dl = await app.inject({ method: 'GET', url });
    expect(dl.statusCode).toBe(200);
    expect(dl.headers['content-type']).toBe('application/pdf');
    expect(dl.headers['x-content-type-options']).toBe('nosniff');
    expect(dl.headers['cache-control']).toBe('no-store');
    expect(dl.headers['content-disposition']).toContain('attachment;');
    expect(dl.rawPayload.equals(pdfBytes)).toBe(true);

    // Tampered token fails closed (403)
    const tampered = await app.inject({ method: 'GET', url: `${url}tamper` });
    expect(tampered.statusCode).toBe(403);
  });

  it('quarantines ELF executable disguised as PDF, active HTML/SVG, infected EICAR, and scanner outage (fail-closed)', async () => {
    // 1. ELF executable disguised as application/pdf
    const fakePdfElf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);
    const elfRes = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${convIdA}/media`,
      headers: { cookie: cookieA },
      payload: {
        filename: 'invoice.pdf',
        declared_mime: 'application/pdf',
        content_base64: fakePdfElf.toString('base64')
      }
    });
    expect(elfRes.statusCode).toBe(202);
    const elfAtt = elfRes.json().item;
    expect(elfAtt.scanStatus).toBe('QUARANTINED');
    expect(elfAtt.quarantineReason).toBe('EXECUTABLE_BLOCKED');

    // Quarantined file cannot be signed for download
    const elfSign = await app.inject({
      method: 'POST',
      url: `/v1/media/${elfAtt.id}/signed-url`,
      headers: { cookie: cookieA },
      payload: {}
    });
    expect(elfSign.statusCode).toBe(403);

    // 2. HTML/Script disguised as text/plain
    const htmlBuf = Buffer.from('<html><body><script>alert(1)</script></body></html>', 'utf8');
    const htmlRes = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${convIdA}/media`,
      headers: { cookie: cookieA },
      payload: {
        filename: 'notes.txt',
        declared_mime: 'text/plain',
        content_base64: htmlBuf.toString('base64')
      }
    });
    expect(htmlRes.statusCode).toBe(202);
    expect(htmlRes.json().item.scanStatus).toBe('QUARANTINED');
    expect(htmlRes.json().item.quarantineReason).toBe('ACTIVE_SCRIPT_OR_HTML_BLOCKED');

    // 3. ClamAV detects INFECTED malware (EICAR simulation)
    scannerVerdict = {
      status: 'INFECTED',
      signature: 'Eicar-Test-Signature',
      detail: 'stream: Eicar-Test-Signature FOUND'
    };
    const pdfBytes = Buffer.from('%PDF-1.4\nEICAR-PAYLOAD\n%%EOF', 'utf8');
    const infRes = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${convIdA}/media`,
      headers: { cookie: cookieA },
      payload: {
        filename: 'infected.pdf',
        declared_mime: 'application/pdf',
        content_base64: pdfBytes.toString('base64')
      }
    });
    expect(infRes.statusCode).toBe(202);
    expect(infRes.json().item.scanStatus).toBe('INFECTED');

    const infSign = await app.inject({
      method: 'POST',
      url: `/v1/media/${infRes.json().item.id}/signed-url`,
      headers: { cookie: cookieA },
      payload: {}
    });
    expect(infSign.statusCode).toBe(403);

    // 4. ClamAV scanner UNAVAILABLE -> must fail closed to QUARANTINED (never CLEAN)
    scannerVerdict = { status: 'UNAVAILABLE', signature: null, detail: 'CLAMD_ERROR:ECONNREFUSED' };
    const downRes = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${convIdA}/media`,
      headers: { cookie: cookieA },
      payload: {
        filename: 'during-outage.pdf',
        declared_mime: 'application/pdf',
        content_base64: pdfBytes.toString('base64')
      }
    });
    expect(downRes.statusCode).toBe(202);
    expect(downRes.json().item.scanStatus).toBe('QUARANTINED');
    expect(downRes.json().item.quarantineReason).toBe('SCANNER_UNAVAILABLE_FAIL_CLOSED');

    // 5. Oversize attachment (> 64 KiB test cap) rejected with 422
    const huge = Buffer.alloc(70 * 1024, 0x41);
    const hugeRes = await app.inject({
      method: 'POST',
      url: `/v1/conversations/${convIdA}/media`,
      headers: { cookie: cookieA },
      payload: {
        filename: 'too-big.txt',
        declared_mime: 'text/plain',
        content_base64: huge.toString('base64')
      }
    });
    expect(hugeRes.statusCode).toBe(422);
  });
});
