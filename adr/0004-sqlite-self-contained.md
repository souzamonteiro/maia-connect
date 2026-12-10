# ADR 0004 — Self-Contained Persistence with SQLite (F1)
Status: approved (F1).

## Context
To enable self-contained development and testing without external dependencies (PostgreSQL, Redis, Docker), SQLite was chosen for F1 via Node.js 24 LTS built-in `node:sqlite` (`DatabaseSync`).

## Decision
- Use `node:sqlite` with `WAL` mode, `PRAGMA foreign_keys = ON`, `STRICT` tables, and `BEGIN IMMEDIATE` transactions to serialize `epoch`, `sequence`, and worker leases.
- Run the worker with transactional polling directly on SQLite, without Redis/BullMQ in F1.
- Isolate all SQL access in `packages/persistence` behind typed repositories and domain interfaces, preserving future portability to PostgreSQL.

## Known Divergences and Limitations
- Compared to `docs/06-DATA-API.md`: SQLite does not have native `Row-Level Security` (RLS) or database roles without `BYPASSRLS`.
- Mitigation in F1: strict derivation of `tenant_id` from the authenticated session, `tenant_id`-scoped repositories, composite foreign keys `(tenant_id, id)` in the SQLite schema, and mandatory negative cross-tenant tests.
- Revisit this decision before multi-node scaling or production certification (F5).
