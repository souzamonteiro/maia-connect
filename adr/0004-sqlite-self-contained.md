# ADR 0004 — Single-Host Persistence with SQLite

Status: approved for the current roadmap and single-host pilot, subject to pilot acceptance tests.

## Decision

Run the API and worker on one host with a durable local filesystem and SQLite through Node.js 24 `node:sqlite`. Use WAL, foreign key enforcement, STRICT tables, bounded busy waits, and short `BEGIN IMMEDIATE` transactions to serialize conversation authority and queue claims. The worker polls the durable inbox and outbox directly.

SQLite has no native row-level security. Derive the tenant from authenticated identity, enforce tenant and resource authorization at application entry points, scope queries by tenant, and use composite foreign keys for tenant-owned references where defined. Limit direct database access to the service account and authorized operators. Cover enabled interfaces with negative tenant isolation tests.

## Operational acceptance

Measure writer contention, queue lag, recovery after process restart, and backup restoration on the intended host. Use consistent SQLite snapshots and coordinate attachment recovery. SQLite provides a single-writer database and the reference deployment has a single host failure domain. Revisit the decision if measured capacity, recovery objectives, or a future availability requirement exceeds this topology.
