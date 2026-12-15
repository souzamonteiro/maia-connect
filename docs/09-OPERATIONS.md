# Deployment and Operations
Isolate development, staging, and production data and credentials. The proposed pilot runs the Node.js API and worker as unprivileged systemd services on one Linux host with persistent local SQLite and private attachment storage. Reuse existing HTTPS ingress or Maia Edge with WireGuard for private hosting. Keep inference, RAG, and ERP services private. Use a native scanner service when attachments are enabled. Supply secrets outside the repository, health checks, and resource limits.

Docker and Compose are outside deployment scope. Keep the SQLite file, WAL, and SHM on the same persistent local filesystem. Validate isolation, writer contention, and recovery against the pilot requirements on the selected host. Without internet access, WhatsApp is unavailable. Operators can use local history while the panel and database remain reachable.
```mermaid
flowchart LR
 DEV[Dev & Simulator] --> CI[CI Tests & Scans]
 CI --> STG[Staging Test Number]
 STG --> G{Human Approval}
 G --> PROD[Pilot Production]
 PROD --> OBS[Metrics & Alerts]
 OBS --> R[Runbooks & Rollback]
```
Runbook: check readiness, inbox/outbox lag, Meta errors, `UNKNOWN`, queues, latency, disk, scan, LLM, and DB. If Meta fails, pause sends, preserve queue, revalidate window on resume. If LLM fails, route to human. If scanner fails, keep quarantine. If database fails, do not acknowledge webhook; restore and reconcile. If leak suspected, revoke sessions/tokens, isolate, preserve evidence, and escalate. Use the SQLite online backup API for consistent database snapshots with coordinated attachment backups and encrypted offsite copies. Select the snapshot interval from the approved RPO. Restore the database and attachments to an isolated host, run integrity and foreign-key checks, and reconcile inbox/outbox work and ambiguous sends before enabling dispatch. Measure the age of recovered data and total recovery time in drills. The initial RPO of 5 minutes and RTO of 30 minutes are targets pending pilot validation. Deploy: backup, backward-compatible migration, smoke test, canary, application release rollback; irreversible migration requires a restore plan. Initial SLO 99.9% for own service, measuring dependencies separately. Initial sizing to validate: 4 vCPU / 8–16 GB RAM for pilot app and DB; LLM separate, storage per volume. Not a benchmark.

Native Linux deployment & recovery tooling (`deploy/`):
- Unprivileged systemd units (`deploy/maia-connect-api.service`, `deploy/maia-connect-worker.service`), environment template (`deploy/maia-connect.env.example`), and installer script (`deploy/install.sh`, supporting `--dry-run`) running under the dedicated `maia` system user with `NoNewPrivileges=true`, `ProtectSystem=strict`, and `PrivateTmp=true`.
- Online SQLite snapshot & restore drill (`packages/persistence/src/backup.ts`, `deploy/backup-sqlite.mjs`, `deploy/restore-sqlite.mjs`): executes `VACUUM INTO` without halting active WAL writers, verifies `PRAGMA integrity_check` and `PRAGMA foreign_key_check`, writes a SHA-256 `.manifest.json`, rejects tampered archives fail-closed on restore, transitions ambiguous in-flight external `outbox.state='SENDING'` rows to `'UNKNOWN'` (`RESTORE_AMBIGUOUS_INFLIGHT`), releases stale `inbox` leases, and reports measured `rtoMs` (verified in `tests/integration/backup-restore-drill.test.ts`, T15).
