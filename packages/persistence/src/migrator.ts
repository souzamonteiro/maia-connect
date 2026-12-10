import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SqliteDatabase } from './database.js';

const DEFAULT_MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

export function runMigrations(
  sqlite: SqliteDatabase,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR
): string[] {
  sqlite.db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    ) STRICT;
  `);

  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const newlyApplied: string[] = [];

  for (const file of files) {
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    const applied = sqlite.withImmediateTransaction((db) => {
      if (db.prepare('SELECT 1 FROM schema_migrations WHERE version = ?').get(file)) {
        return false;
      }
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
        file,
        new Date().toISOString()
      );
      return true;
    });
    if (applied) newlyApplied.push(file);
  }

  return newlyApplied;
}
