#!/usr/bin/env node
import { restoreSqliteBackup } from '../packages/persistence/dist/index.js';

const [backupFile, targetPath] = process.argv.slice(2);
if (!backupFile || !targetPath) {
  console.error('Usage: node deploy/restore-sqlite.mjs <backup.sqlite> <target.sqlite>');
  process.exit(1);
}

const result = restoreSqliteBackup(backupFile, targetPath);
console.log(JSON.stringify({ ok: true, ...result }));
