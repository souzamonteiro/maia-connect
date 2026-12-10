# Deployment and Operations
Isolated dev, staging, and production environments. Compose with nginx, api, worker, database, redis, clamav, and private storage. Images pinned by version/digest, non-root user, healthchecks, persistent volumes, resource limits, internal network; only 443 public. Configuration via secrets; `.env.example` without real values. Valid HTTPS for webhook; Maia Edge/VPN for Ollama and local ERP. Without internet, WhatsApp is unavailable; the panel can operate over local history if reachable. Do not promise offline external sending.
```mermaid
flowchart LR
 DEV[Dev & Simulator] --> CI[CI Tests & Scans]
 CI --> STG[Staging Test Number]
 STG --> G{Human Approval}
 G --> PROD[Pilot Production]
 PROD --> OBS[Metrics & Alerts]
 OBS --> R[Runbooks & Rollback]
```
Runbook: check readiness, inbox/outbox lag, Meta errors, `UNKNOWN`, queues, latency, disk, scan, LLM, and DB. If Meta fails, pause sends, preserve queue, revalidate window on resume. If LLM fails, route to human. If Redis fails, fall back to DB polling. If scanner fails, keep quarantine. If database fails, do not acknowledge webhook; restore and reconcile. If leak suspected, revoke sessions/tokens, isolate, preserve evidence, and escalate. Database backup with WAL/PITR and consistent files, encrypted offsite copy, monthly restore test. RPO 5 min / RTO 30 min targets depend on infrastructure and testing. Deploy: backup, backward-compatible migration, smoke test, canary, image rollback; irreversible migration requires a restore plan. Initial SLO 99.9% for own service, measuring dependencies separately. Initial sizing to validate: 4 vCPU / 8–16 GB RAM for pilot app and DB; LLM separate, storage per volume. Not a benchmark.
