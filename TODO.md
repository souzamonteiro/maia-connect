# Maia Connect — Project TODO & Phase Tracker

> Local verification through F2 Meta Cloud API adapter/emulator + Media/ClamAV pipeline (T10), F3 Support Desk/WebSocket, F4 Maia RAG/Copilot/Maia Chat/Tools (T17) + Generic Workflow ERP Exports + Eval Dataset, and F5 Native Linux `deploy/` + SQLite Backup/Restore Drill (T15) + Load Benchmark (T18): `18` test files, `52/52` passing. The npm dependency audit reported zero vulnerabilities.
> Current modes: **Self-contained SQLite (`node:sqlite`) + Meta Cloud API–compatible Simulator (`WHATSAPP_MODE=whatsapp_simulator`, default port `3210`) + Local Simulator (`WHATSAPP_MODE=simulator`) + Local Ollama (`qwen2.5:3b`) or Maia Chat (`LLM_PROVIDER=maia-chat`) + Maia RAG (`127.0.0.1:4310`)**.

---

## F0 — Discovery & Alignment
- [x] Read and align normative documentation (`docs/00-INDEX.md` through `docs/14-REFERENCES.md`)
- [x] Approve core ADRs: `0001-modular-monolith.md`, `0002-official-whatsapp.md`, `0003-authority.md`
- [x] Record self-contained SQLite decision and RLS limitation (`adr/0004-sqlite-self-contained.md`)
- [x] Record local `scrypt` + session authentication decision (`adr/0005-auth-local-session.md`)
- [x] Record channel-agnostic port/adapter contract (`adr/0006-channel-port-adapter.md`)
- [ ] Complete business discovery with Elton (`docs/13-DISCOVERY.md`: WABA ownership, Coexistence eligibility, volume, departments, SLA, LGPD retention, commercial licensing, Maia RAG contract)

---

## F1 — Foundation (Self-Contained SQLite, Tenant, Identity & Simulator)
- [x] Monorepo workspace (`npm workspaces`, TypeScript `strict: true`, `package-lock.json`, CI workflow `.github/workflows/ci.yml`)
- [x] `@maia/domain`: conversation state machine (`BOT`, `QUEUED`, `HUMAN`, `CLOSED`), `expected_epoch` fencing, RBAC deny-by-default, `ChannelOutboundTransport` port
- [x] `@maia/contracts`: `application/problem+json`, simulator inbound validation (`ajv`), initial `contracts/openapi-v1.json`
- [x] `@maia/persistence`: forward-only SQLite migrations (`0001`–`0008`), `WAL` + `BEGIN IMMEDIATE`, composite FKs `(tenant_id, id)`, append-only `audit_logs` triggers, scoped repositories
- [x] `@maia/identity`: `node:crypto` `scrypt` hashing, SHA-256 revocable sessions, `HttpOnly` cookies, tenant derived strictly from session
- [x] `@maia/observability`: `pino` logger with secret/PII redaction, `/health/live`, `/health/ready`
- [x] `@maia/simulator`: deterministic inbound deduplication (`provider, account, event_key`), contact identity scoping (never merge by name), epoch-fenced outbox dispatch, `UNKNOWN` timeout simulation
- [x] `apps/api`: `/v1/auth/*`, `/v1/channels`, `/v1/conversations/*` (`Idempotency-Key`, `expected_epoch`), `/v1/audit`, `/v1/simulator/*`, and local Simulator Web Console (`GET /`)
- [x] `apps/worker`: SQLite polling worker with leases and `ChannelOutboundTransport` registry
- [x] Unit & integration tests (`tests/unit/*`, `tests/integration/*`): T01, T03, T04, T06, T09 (SQLite), T11 (simulator lease recovery), T12, RBAC, append-only audit
- [x] Document all implemented F1 `/v1` endpoints and the simulator workflow endpoint in OpenAPI
- [x] Add OpenAPI coverage for new F3, F4, media (T10), and ERP export endpoints (`contracts/openapi-v1.json`, `47` paths)
- [x] F1 review, PR #1 merged, and main CI passed. See `docs/10-TESTING.md`.
- [x] Retain single-host SQLite and define SQLite-specific security and recovery controls (ADR 0004)

---

## F2 — Official WhatsApp Channel (Meta Cloud API)
- [ ] Validate official Meta Cloud API Graph version, permissions, templates, and Coexistence docs (`docs/14-REFERENCES.md`)
- [x] Implement `GET/POST /webhooks/whatsapp` with raw-body HMAC SHA-256, SQLite batch persistence, and fixture tests (T01/T02 ingress)
- [x] Add optional Twilio Sandbox signed text ingress, manual replies, and delivery callbacks with fixture tests
- [ ] Validate the Twilio Sandbox end to end with an authorized test phone
- [x] Implement Meta WhatsApp inbox processing and `MetaWhatsAppAdapter` implementing `ChannelOutboundTransport` (plus Meta Cloud API–compatible local emulator in `WHATSAPP_MODE=whatsapp_simulator` for development and demos)
- [x] Quarantine unsupported and unrouted webhook events and emit structured warning counts
- [x] 24h UTC customer service window tracking & template-only enforcement outside window (T08 — verified with emulator/fixture tests)
- [x] Media pipeline: magic-byte MIME/size validation, isolated clean/quarantine storage, ClamAV `clamd` fail-closed scanner, short-lived HMAC-signed URLs (`@maia/media`, `apps/api/src/media-routes.ts`, migration `0012`, verified in `tests/integration/media-pipeline-t10.test.ts` — T10)
- [x] Delivery status progression (`sent`, `delivered`, `read`, `failed`) without out-of-order regression (T07 — verified with emulator/fixture tests)
- [x] `UNKNOWN` reconciliation and transient retry with jitter + `429 Retry-After` (T06 — verified with emulator/fixture tests)
- [ ] Official Meta test-number integration & contract tests (live WABA certification: T01, T02, T06, T07, T08, T10)

---

## F3 — Human Support Desk & Realtime
- [x] Full responsive frontend (`apps/web`): queues left, conversation center, customer/quote record right (`docs/07-UX.md`) + slide-over WhatsApp Phone Simulator drawer in simulator modes
- [x] Localize the simulator and support desk in `pt-BR` and `en` (`docs/07-UX.md`) with automated catalog parity tests
- [x] Authenticated WebSocket gateway (`/v1/ws`) + REST cursor reconciliation on reconnect (T16)
- [x] Department/queue filtering, SLA indicators, supervisor reassignment, internal notes (never sent externally)
- [x] Admin console: users, departments/SLA, generic workflow/prompt editor, and operational metrics (`/v1/metrics`) *(business hours and template catalog management remain for F4/F5)*
- [x] Concurrency, handoff/in-flight send, and cross-tenant WS/REST tests (T03, T05, T09, T16)

---

## F4 — AI, RAG & Workflows
> *Note: An initial simulator-only Ollama + configurable workflow prototype was built ahead of F4 for local testing.*
- [x] `@maia/llm`: configurable `OllamaGateway` (`OLLAMA_MODEL`, `OLLAMA_BASE_URL`, `OLLAMA_TIMEOUT_MS`), dynamic GBNF/Ajv2020 schema validation (`contracts/ai-response.schema.json`), circuit breaker
- [x] Configurable per-tenant `workflow_definitions` & `workflow_instances` with multi-turn field memory, ordered conversation `stages`, automatic `target_department` / `handoff_department` routing, customizable `completion_message`, and ERP/CRM data export (canonical JSON, dynamic formula-safe CSV, and HMAC-SHA256 signed webhooks via `migration 0012` & `apps/api/src/export-routes.ts`)
- [x] Epoch-fenced bot replies and system handoff (`T04`, `T12`)
- [x] Integrate **Maia RAG** (`packages/rag`) with per-tenant fail-closed collection ACL filtering, traceable citation `evidence_ids` (`message_evidence`), and Admin UI / CLI ingestion (`migration 0011`)
- [x] Localize customer-facing workflows (`pt-BR` and `en` in `packages/llm/src/prompt.ts`) and implement `MaiaChatGateway` (`LLM_PROVIDER=maia-chat`, OpenAI-compatible `/v1/chat/completions` adapter)
- [x] Human copilot draft suggestions (`POST /v1/conversations/:id/suggest` using AI + Maia RAG — never auto-sent without operator review/click)
- [x] Read-only tool allowlist & authorization framework (`ReadOnlyToolRegistry` in `packages/llm/src/tools.ts`) + adversarial prompt-injection test suite (`T17`, `tests/unit/prompt-injection-and-tools.test.ts`; ERP-specific read-only connectors pending Elton discovery)
- [x] Anonymized real-case evaluation dataset (`evals/label-pilot-dataset.json` + `scripts/run-eval.mjs` + `tests/unit/eval-dataset.test.ts`, covering label manufacturing pilot, non-label generic workflow, RAG grounding, and T17 prompt injections)

---

## F5 — Pilot & Operations
- [ ] Verify WhatsApp Coexistence eligibility and app-echo behavior (`T14`)
- [x] Native Linux `deploy/` with unprivileged systemd services (`maia-connect-api.service`, `maia-connect-worker.service`), persistent storage, secrets template, and `deploy/install.sh --dry-run` (ready for existing HTTPS ingress / Maia Edge)
- [x] SQLite online snapshot backup (`VACUUM INTO` + SHA-256 manifest) and full isolated restore drill measuring RTO, integrity/FKs, and in-flight `SENDING -> UNKNOWN` reconciliation (`T15`, `deploy/backup-sqlite.mjs`, `deploy/restore-sqlite.mjs`, `tests/integration/backup-restore-drill.test.ts`)
- [x] Load benchmark harness (`scripts/load-test-t18.mjs`, `tests/integration/load-benchmark-t18.test.ts`): verified `100` simulated attendants / `10,000` events with `0` errors and `P95 = 123.9 ms` (`< 200 ms`, `2,210 ops/sec`) *(continuous 72h production soak test remains a pre-pilot staging gate)*
- [ ] Operator training with simulator & failure scenarios
- [ ] Final security review and Elton pilot sign-off
