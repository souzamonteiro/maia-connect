# Maia Connect — Project TODO & Phase Tracker

> Local verification through F2 webhook ingress and Twilio Sandbox fixtures: `8` test files, `23/23` passing. The npm dependency audit reported zero vulnerabilities.
> Current mode: **Self-contained SQLite (`node:sqlite`) + Local Simulator (`WHATSAPP_MODE=simulator`) + Local Ollama (`qwen2.5:3b`)**.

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
- [ ] Add OpenAPI coverage for new F3 endpoints as they ship
- [x] F1 review, PR #1 merged, and main CI passed. See `docs/10-TESTING.md`.
- [x] Retain single-host SQLite and define SQLite-specific security and recovery controls (ADR 0004)

---

## F2 — Official WhatsApp Channel (Meta Cloud API)
- [ ] Validate official Meta Cloud API Graph version, permissions, templates, and Coexistence docs (`docs/14-REFERENCES.md`)
- [x] Implement `GET/POST /webhooks/whatsapp` with raw-body HMAC SHA-256, SQLite batch persistence, and fixture tests (T01/T02 ingress)
- [x] Add optional Twilio Sandbox signed text ingress, manual replies, and delivery callbacks with fixture tests
- [ ] Validate the Twilio Sandbox end to end with an authorized test phone
- [ ] Implement Meta WhatsApp inbox processing and `MetaWhatsAppAdapter` implementing `ChannelOutboundTransport`
- [x] Quarantine unsupported and unrouted webhook events and emit structured warning counts
- [ ] 24h UTC customer service window tracking & template-only enforcement outside window (T08)
- [ ] Media pipeline: server-side download, real MIME/size validation, quarantine, ClamAV fail-closed scan, short-lived authorized URLs (T10)
- [ ] Delivery status progression (`sent`, `delivered`, `read`, `failed`) without out-of-order regression (T07)
- [ ] `UNKNOWN` reconciliation and transient retry with jitter + `429 Retry-After` (T06)
- [ ] Official Meta test-number integration & contract tests (T01, T02, T06, T07, T08, T10)

---

## F3 — Human Support Desk & Realtime
- [ ] Full responsive frontend (`apps/web`): queues left, conversation center, customer/quote record right (`docs/07-UX.md`)
- [ ] Localize the simulator and support desk in `pt-BR` and `en` (`docs/07-UX.md`)
- [ ] Authenticated WebSocket gateway + REST cursor reconciliation on reconnect (T16)
- [ ] Department/queue filtering, SLA indicators, supervisor reassignment, internal notes (never sent externally)
- [ ] Admin console: users, departments, queues, channels, templates, business hours, policies, metrics
- [ ] Concurrency, handoff/in-flight send, and cross-tenant WS/REST tests (T03, T05, T09, T16)

---

## F4 — AI, RAG & Workflows
> *Note: An initial simulator-only Ollama + configurable workflow prototype was built ahead of F4 for local testing.*
- [x] `@maia/llm`: configurable `OllamaGateway` (`OLLAMA_MODEL`, `OLLAMA_BASE_URL`, `OLLAMA_TIMEOUT_MS`), dynamic GBNF/Ajv2020 schema validation (`contracts/ai-response.schema.json`), circuit breaker
- [x] Configurable per-tenant `workflow_definitions` & `workflow_instances` with multi-turn field memory and customizable `completion_message`
- [x] Epoch-fenced bot replies and system handoff (`T04`, `T12`)
- [ ] Integrate **Maia RAG** (`packages/rag`) with per-tenant ACL filtering, document versioning, and citation `evidence_ids`
- [ ] Localize customer-facing workflows and evaluate Maia Chat as an inference adapter
- [ ] Human copilot draft suggestions (never auto-sent without operator click)
- [ ] Read-only tool allowlist & authorization framework + adversarial prompt-injection test suite (T17)
- [ ] Anonymized real-case evaluation dataset (label manufacturing pilot)

---

## F5 — Pilot & Operations
- [ ] Verify WhatsApp Coexistence eligibility and app-echo behavior (`T14`)
- [ ] Native Linux `deploy/` with unprivileged systemd services, persistent storage, secrets, and existing HTTPS ingress or Maia Edge
- [ ] SQLite snapshot backup and full restore drill measuring RPO/RTO and data integrity (`T15`)
- [ ] Load & 72h soak test (`100` simulated attendants, `10k` events, P95 `< 200 ms`, `T18`)
- [ ] Operator training with simulator & failure scenarios
- [ ] Final security review and Elton pilot sign-off
