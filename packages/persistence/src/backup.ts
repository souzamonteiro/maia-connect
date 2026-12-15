import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface BackupManifest {
  filename: string;
  sha256: string;
  sizeBytes: number;
  createdAt: string;
  integrityOk: boolean;
  foreignKeysOk: boolean;
  tableCounts: Record<string, number>;
}

export interface RestoreResult {
  restoredPath: string;
  rtoMs: number;
  checksumVerified: boolean;
  integrityOk: boolean;
  foreignKeysOk: boolean;
  reconciledOutboxUnknown: number;
  releasedInboxLeases: number;
}

function sha256File(filePath: string): string {
  const hash = createHash('sha256');
  hash.update(readFileSync(filePath));
  return hash.digest('hex');
}

function verifyDatabaseHealth(db: DatabaseSync): {
  integrityOk: boolean;
  foreignKeysOk: boolean;
} {
  const integrityRow = db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined;
  const integrityOk = integrityRow?.integrity_check === 'ok';
  const fkViolations = db.prepare('PRAGMA foreign_key_check').all();
  const foreignKeysOk = fkViolations.length === 0;
  return { integrityOk, foreignKeysOk };
}

/**
 * Creates a consistent online SQLite snapshot via VACUUM INTO without stopping active WAL writers,
 * validates integrity and foreign keys, and writes a SHA-256 manifest (T15 / docs/09-OPERATIONS.md).
 */
export function createSqliteBackup(sourceDbPath: string, outputDir: string): {
  backupPath: string;
  manifestPath: string;
  manifest: BackupManifest;
} {
  const resolvedSource = resolve(sourceDbPath);
  if (!existsSync(resolvedSource)) {
    throw new Error(`Source SQLite database not found: ${resolvedSource}`);
  }
  const resolvedOutDir = resolve(outputDir);
  mkdirSync(resolvedOutDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `maia-connect-${stamp}.sqlite`;
  const backupPath = join(resolvedOutDir, filename);
  const manifestPath = `${backupPath}.manifest.json`;

  const sourceDb = new DatabaseSync(resolvedSource);
  try {
    sourceDb.exec('PRAGMA busy_timeout = 5000');
    const escapedTarget = backupPath.replace(/'/g, "''");
    sourceDb.exec(`VACUUM INTO '${escapedTarget}'`);
  } finally {
    sourceDb.close();
  }

  const snapDb = new DatabaseSync(backupPath, { readOnly: true });
  let integrityOk = false;
  let foreignKeysOk = false;
  const tableCounts: Record<string, number> = {};
  try {
    const health = verifyDatabaseHealth(snapDb);
    integrityOk = health.integrityOk;
    foreignKeysOk = health.foreignKeysOk;
    for (const tbl of ['tenants', 'users', 'conversations', 'messages', 'outbox', 'inbox', 'audit_logs']) {
      try {
        const row = snapDb.prepare(`SELECT COUNT(*) AS total FROM ${tbl}`).get() as { total?: number } | undefined;
        tableCounts[tbl] = Number(row?.total ?? 0);
      } catch {
        // table may not exist on older schema snapshots
      }
    }
  } finally {
    snapDb.close();
  }

  if (!integrityOk || !foreignKeysOk) {
    rmSync(backupPath, { force: true });
    throw new Error(`Snapshot failed verification (integrityOk=${integrityOk}, foreignKeysOk=${foreignKeysOk})`);
  }

  const manifest: BackupManifest = {
    filename: basename(backupPath),
    sha256: sha256File(backupPath),
    sizeBytes: statSync(backupPath).size,
    createdAt: new Date().toISOString(),
    integrityOk,
    foreignKeysOk,
    tableCounts
  };
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  return { backupPath, manifestPath, manifest };
}

/**
 * Restores a verified SQLite backup to targetDbPath, validates checksum/integrity/FKs,
 * and reconciles ambiguous in-flight external sends to UNKNOWN before enabling dispatch (T15).
 */
export function restoreSqliteBackup(backupFilePath: string, targetDbPath: string): RestoreResult {
  const startedAt = Date.now();
  const resolvedBackup = resolve(backupFilePath);
  const manifestPath = `${resolvedBackup}.manifest.json`;
  if (!existsSync(resolvedBackup)) {
    throw new Error(`Backup file not found: ${resolvedBackup}`);
  }
  if (!existsSync(manifestPath)) {
    throw new Error(`Backup manifest not found (fail-closed): ${manifestPath}`);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as BackupManifest;
  const actualHash = sha256File(resolvedBackup);
  if (actualHash !== manifest.sha256) {
    throw new Error('Backup SHA-256 checksum mismatch; aborting restore');
  }

  const resolvedTarget = resolve(targetDbPath);
  mkdirSync(dirname(resolvedTarget), { recursive: true });
  rmSync(`${resolvedTarget}-wal`, { force: true });
  rmSync(`${resolvedTarget}-shm`, { force: true });
  copyFileSync(resolvedBackup, resolvedTarget);

  const restoredDb = new DatabaseSync(resolvedTarget);
  try {
    restoredDb.exec('PRAGMA foreign_keys = ON');
    restoredDb.exec('PRAGMA journal_mode = WAL');
    const { integrityOk, foreignKeysOk } = verifyDatabaseHealth(restoredDb);
    if (!integrityOk || !foreignKeysOk) {
      throw new Error(`Restored database failed checks (integrityOk=${integrityOk}, foreignKeysOk=${foreignKeysOk})`);
    }

    const now = new Date().toISOString();
    // Reconcile ambiguous in-flight external sends to UNKNOWN so worker never blindly duplicates messages.
    const outboxRes = restoredDb
      .prepare(
        `UPDATE outbox
         SET state = 'UNKNOWN', error_code = 'RESTORE_AMBIGUOUS_INFLIGHT',
             lease_owner = NULL, lease_until = NULL, updated_at = ?
         WHERE provider <> 'simulator' AND state = 'SENDING'`
      )
      .run(now);

    // Release stale inbox processing leases so unfinished inbound work resumes cleanly.
    const inboxRes = restoredDb
      .prepare(
        `UPDATE inbox
         SET state = 'PENDING', lease_owner = NULL, lease_until = NULL, next_attempt_at = ?
         WHERE state = 'PROCESSING'`
      )
      .run(now);

    return {
      restoredPath: resolvedTarget,
      rtoMs: Date.now() - startedAt,
      checksumVerified: true,
      integrityOk,
      foreignKeysOk,
      reconciledOutboxUnknown: Number(outboxRes.changes),
      releasedInboxLeases: Number(inboxRes.changes)
    };
  } finally {
    restoredDb.close();
  }
}
