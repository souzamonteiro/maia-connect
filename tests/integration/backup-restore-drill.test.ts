import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IdentityService } from '@maia/identity';
import {
  ChannelRepository,
  ConversationRepository,
  createSqliteBackup,
  InboxOutboxRepository,
  InternalNoteRepository,
  RagRepository,
  restoreSqliteBackup,
  runMigrations,
  SqliteDatabase,
  TenantRepository
} from '@maia/persistence';
import { LocalSimulatorService } from '@maia/simulator';

describe('T15 SQLite online snapshot backup and full restore drill', () => {
  let workDir: string;

  beforeEach(() => {
    workDir = mkdtempSync(join(tmpdir(), 'maia-connect-t15-'));
  });

  afterEach(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  it('creates verified VACUUM INTO snapshot, rejects tampered backups, and reconciles in-flight state on isolated restore', async () => {
    const sourceDbPath = join(workDir, 'live.sqlite');
    const backupDir = join(workDir, 'backups');
    const restoredDbPath = join(workDir, 'isolated-restore', 'restored.sqlite');

    // 1. Seed a realistic active database with WAL, tenant, user, conversation, message, note, RAG evidence,
    // an in-flight external WhatsApp SENDING outbox row, and a PROCESSING inbox lease.
    const liveSqlite = new SqliteDatabase({ path: sourceDbPath });
    let tenantId = '';
    let conversationId = '';
    let messageId = '';

    try {
      runMigrations(liveSqlite);
      const tenants = new TenantRepository(liveSqlite);
      const channels = new ChannelRepository(liveSqlite);
      const identity = new IdentityService(liveSqlite);
      const inboxOutbox = new InboxOutboxRepository(liveSqlite);
      const internalNotes = new InternalNoteRepository(liveSqlite);
      const ragRepo = new RagRepository(liveSqlite);
      const simulator = new LocalSimulatorService(liveSqlite);

      tenantId = tenants.create({ slug: 'piloto-t15', name: 'Piloto T15', automationEnabled: true }).id;
      channels.create({
        tenantId,
        provider: 'simulator',
        externalAccount: 'sim-t15',
        externalNumber: '551199990015'
      });

      const user = await identity.createUser({
        email: 'ops@t15.local',
        displayName: 'Ops Engineer',
        password: 'StrongPassword123!'
      });
      identity.addMembership({ tenantId, userId: user.id, role: 'admin' });

      simulator.injectInbound(tenantId, {
        event_key: 'evt-t15-1',
        channel_external_number: '551199990015',
        contact_identity: { type: 'simulator_id', value: 'cli-t15-1', display_name: 'Cliente Drill' },
        body: 'Preciso de 10000 etiquetas BOPP'
      });
      const claimed = inboxOutbox.claimNextInbox('drill-worker', 'simulator');
      expect(claimed).not.toBeNull();
      const processed = simulator.processInboxItem(claimed!);
      conversationId = processed.conversationId;
      messageId = processed.messageId;

      internalNotes.create({
        tenantId,
        conversationId,
        authorUserId: user.id,
        body: 'Nota interna preservada no backup T15'
      });

      ragRepo.upsertConfig({
        tenantId,
        enabled: true,
        collectionId: 'col-t15',
        collectionName: 'Catalogo T15',
        topK: 4,
        minScore: 0.35
      });
      ragRepo.recordMessageEvidence({
        tenantId,
        conversationId,
        messageId,
        items: [
          {
            evidenceId: 'doc-t15:0',
            documentId: 'doc-t15',
            filename: 'catalogo-t15.pdf',
            score: 0.92,
            snippet: 'BOPP resistente a freezer.',
            startLine: 1,
            endLine: 10,
            collectionId: 'col-t15'
          }
        ]
      });

      // Inject an in-flight external WhatsApp SENDING outbox row and a PROCESSING inbox item
      const now = new Date().toISOString();
      liveSqlite.db
        .prepare(
          `INSERT INTO outbox (
            id, tenant_id, conversation_id, message_id, expected_epoch, provider,
            payload_json, state, attempts, next_attempt_at, lease_owner, lease_until,
            created_at, updated_at
          ) VALUES (?, ?, ?, ?, 1, 'whatsapp', '{"text":"enviando"}', 'SENDING', 1, ?, 'worker-crashed', ?, ?, ?)`
        )
        .run('outbox-t15-inflight', tenantId, conversationId, messageId, now, now, now, now);

      liveSqlite.db
        .prepare(
          `INSERT INTO inbox (
            id, tenant_id, provider, account, event_key, payload_json,
            state, attempts, next_attempt_at, lease_owner, lease_until, created_at
          ) VALUES (?, ?, 'whatsapp', 'waba-1', 'evt-inflight-1', '{"entry":[]}', 'PROCESSING', 1, ?, 'worker-crashed', ?, ?)`
        )
        .run('inbox-t15-inflight', tenantId, now, now, now);

      // 2. Run online backup while live WAL connection is STILL OPEN
      const backup = createSqliteBackup(sourceDbPath, backupDir);
      expect(backup.manifest.integrityOk).toBe(true);
      expect(backup.manifest.foreignKeysOk).toBe(true);
      expect(backup.manifest.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(backup.manifest.tableCounts.tenants).toBe(1);
      expect(backup.manifest.tableCounts.conversations).toBe(1);
      expect(backup.manifest.tableCounts.messages).toBe(1);

      // 3. Restore to isolated path and verify reconciliation + RTO measurement
      const restore = restoreSqliteBackup(backup.backupPath, restoredDbPath);
      expect(restore.checksumVerified).toBe(true);
      expect(restore.integrityOk).toBe(true);
      expect(restore.foreignKeysOk).toBe(true);
      expect(restore.rtoMs).toBeGreaterThanOrEqual(0);
      expect(restore.rtoMs).toBeLessThan(30 * 60 * 1000);
      expect(restore.reconciledOutboxUnknown).toBe(1);
      expect(restore.releasedInboxLeases).toBe(1);

      // 4. Inspect restored DB directly to confirm all records and reconciliations
      const restoredSqlite = new SqliteDatabase({ path: restoredDbPath });
      try {
        const convRepo = new ConversationRepository(restoredSqlite);
        const restoredNotes = new InternalNoteRepository(restoredSqlite);
        const restoredRag = new RagRepository(restoredSqlite);

        const conv = convRepo.getById(tenantId, conversationId);
        expect(conv.id).toBe(conversationId);

        const notes = restoredNotes.listByConversation(tenantId, conversationId);
        expect(notes).toHaveLength(1);
        expect(notes[0]?.body).toBe('Nota interna preservada no backup T15');

        const ragCfg = restoredRag.getConfig(tenantId);
        expect(ragCfg.collectionId).toBe('col-t15');
        const evidence = restoredRag.listConversationEvidence(tenantId, conversationId);
        expect(evidence).toHaveLength(1);
        expect(evidence[0]?.evidenceId).toBe('doc-t15:0');

        const outboxRow = restoredSqlite.db
          .prepare('SELECT state, error_code, lease_owner FROM outbox WHERE id = ?')
          .get('outbox-t15-inflight') as { state: string; error_code: string; lease_owner: string | null };
        expect(outboxRow).toEqual({
          state: 'UNKNOWN',
          error_code: 'RESTORE_AMBIGUOUS_INFLIGHT',
          lease_owner: null
        });

        const inboxRow = restoredSqlite.db
          .prepare('SELECT state, lease_owner FROM inbox WHERE id = ?')
          .get('inbox-t15-inflight') as { state: string; lease_owner: string | null };
        expect(inboxRow).toEqual({
          state: 'PENDING',
          lease_owner: null
        });
      } finally {
        restoredSqlite.close();
      }

      // 5. Tampering with backup file must fail closed on checksum verification
      const tamperedBytes = Buffer.concat([readFileSync(backup.backupPath), Buffer.from('corrupted')]);
      writeFileSync(backup.backupPath, tamperedBytes);
      expect(() => restoreSqliteBackup(backup.backupPath, join(workDir, 'tampered.sqlite'))).toThrow(
        /checksum mismatch/i
      );
    } finally {
      liveSqlite.close();
    }
  });
});
