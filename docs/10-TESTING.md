# Testing Strategy
Unit: states, policies, window, normalization, schemas, RBAC. Integration with real SQLite and enabled native services; E2E browser + simulator; Meta contract with anonymized fixtures and official staging. Failure and concurrency tests with deterministic barriers. CI: lint, typecheck, unit, integration, E2E, SCA, secret scan, build. No real credentials in CI.

| ID | Scenario | Expected Result |
|---|---|---|
| T01 | webhook repeated 100 times | one message persisted |
| T02 | crash after commit before ACK | redelivery without duplication |
| T03 | two attendants claim simultaneously | one wins, other gets 409 |
| T04 | LLM finishes after handoff | stale reply discarded |
| T05 | handoff during external send | in-flight send recorded, no new bot |
| T06 | ambiguous Meta timeout | `UNKNOWN` without blind retry |
| T07 | out-of-order status | state never regresses |
| T08 | window expires in queue | block free-form send |
| T09 | adversarial tenant | zero leak REST/WS/RAG/storage |
| T10 | EICAR and unavailable scanner | quarantine |
| T11 | SQLite worker restarts after claiming work | Durable pending records and expired internal leases recover. Ambiguous external attempts enter review. |
| T12 | LLM unavailable | human handling continues |
| T13 | concurrent opt-out | campaign does not start after confirmed revocation |
| T14 | manual app echo | suspend bot without duplicate send |
| T15 | Restore a consistent SQLite snapshot and its attachments on an isolated host | Integrity and foreign-key checks pass, work is reconciled, and measured RPO/RTO meet approved targets |
| T16 | WS reconnect | cursor recovers events |
| T17 | prompt injection | no unauthorized tool executed |
| T18 | 72h soak and 10k events | zero silent loss in observed set |

Initial load target: 100 simulated attendants, 10k events, P95 internal text API <200 ms on test LAN (excluding Meta/LLM); measure throughput, CPU, RAM, disk, lag, and errors. Record hardware, version, dataset, script, and results. Certification: all critical tests passed, no open critical risks, backup restored, pilot approved by Elton. Do not confuse targets with results.

## F1 local review

- High, resolved in F1. Conversation command receipts previously shared a tenant-wide key scope and committed after the transition. Receipts are now scoped to the operator and committed with the epoch change and audit entry. Manual message replays require the original operator and identical content. Migration 0006 records the sender for new messages. Pre-migration manual messages remain readable and replay of their keys returns a conflict because their sender cannot be verified. Pre-migration transition receipts are outside the new operator scope. Stale retries are fenced by the conversation epoch.
- High, resolved for simulator recovery. Repeat simulator dispatch returns the terminal result already recorded. Expired external send leases move to `UNKNOWN`. External transport fencing, persistence of delivery results, and reconciliation remain F2 gates.
- Medium, resolved in F1. The channel API excludes internal secret references. Request logging uses the registered route rather than the raw URL. Migration version checks now run inside the same SQLite transaction as the migration.
- Open. Conversation reads remain tenant-scoped for the simulator. Department and queue authorization for the operator desk requires the F3 REST and WebSocket isolation matrix. SQLite has no native RLS.
- Evidence. A clean typecheck, build, and local suite passed (6 files, 14 tests). The OpenAPI check matched 19 registered operations and compiled 50 request, response, and parameter schemas with Ajv 2020. The SQLite 0005-to-0006 upgrade and repeat startup passed, including the foreign-key check. The npm audit reported zero vulnerabilities. Formal PR review and real-provider tests remain outstanding.

## F2–F5 local verification & T18 benchmark evidence

- **Automated test suite:** `18` test files, `52/52` tests passing (`npm test`), covering F1–F5 locally including T01–T12, T15 (`tests/integration/backup-restore-drill.test.ts`), T16 (`tests/integration/support-desk-realtime.test.ts`), T17 (`tests/unit/prompt-injection-and-tools.test.ts`, `tests/unit/eval-dataset.test.ts`), T10 (`tests/integration/media-pipeline-t10.test.ts`), generic configurable workflows + ERP JSON/CSV/HMAC-webhook exports (`tests/integration/workflow-exports-and-routing.test.ts`), and CI-profile T18 (`tests/integration/load-benchmark-t18.test.ts`).
- **OpenAPI contract (`contracts/openapi-v1.json`):** `47` documented paths (v`0.2.0`), covering Support Desk, WebSocket `/v1/ws`, Maia RAG, Human Copilot, generic workflow JSON/CSV/webhook exports, and T10 media endpoints.
- **F4 Anonymized Evaluation (`scripts/run-eval.mjs evals/label-pilot-dataset.json`):** `9/9` cases passing (`100%` pass rate, `100%` prompt-injection block rate, `0%` hallucinated citations).
- **F5 Load Benchmark (`scripts/load-test-t18.mjs --attendants=100 --events=10000` on `dev02`, Node.js 24, SQLite WAL + `synchronous=NORMAL`):**
  - `100` concurrent authenticated attendants, `10,000` mixed API events completed in `4,524.9 ms` (`2,210 ops/sec`), `0` server errors (`5xx`).
  - Latencies: `P50 = 41.52 ms`, `P95 = 123.9 ms` (`< 200 ms` target), `P99 = 144.71 ms`, `max = 162.8 ms`.
  - *Note:* Live 72h continuous soak test and live Meta WABA test-number certification remain external/staging gates.
