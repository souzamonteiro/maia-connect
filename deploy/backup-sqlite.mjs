#!/usr/bin/env node
import { createSqliteBackup } from '../packages/persistence/dist/index.js';

const sourcePath = process.argv[2] ?? process.env.SQLITE_PATH ?? '/var/lib/maia-connect/maia-connect.sqlite';
const outputDir = process.argv[3] ?? process.env.BACKUP_DIR ?? '/var/backups/maia-connect';

const result = createSqliteBackup(sourcePath, outputDir);
console.log(JSON.stringify({
  ok: true,
  backupPath: result.backupPath,
  manifestPath: result.manifestPath,
  sha256: result.manifest.sha256,
  sizeBytes: result.manifest.sizeBytes,
  tableCounts: result.manifest.tableCounts
}));
