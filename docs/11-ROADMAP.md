# Roadmap and Backlog
Initial estimate 6–8 weeks for MVP, conditioned on team, Meta, and certification. Each phase requires approval and evidence.

| Phase | Deliverables | Gate |
|---|---|---|
| F0 discovery | processes, account, policies, ADRs, baseline | scope and risks approved |
| F1 foundation | workspace, CI, native Node.js/local SQLite with tenant isolation and durable work queues, migrations, auth/RBAC, tenant, simulator | isolation and real build/tests |
| F2 WhatsApp | webhook, inbox/outbox, media, status, templates, window | T01,T02,T06,T07,T08,T10 |
| F3 human | localized panel, queues, assignment, WS, audit | T03,T05,T09,T16 |
| F4 AI | gateway, RAG, quote workflow, handoff, copilot | T04,T12,T17 |
| F5 pilot | coexistence, operations, load, restore, training | T14,T15,T18 and sign-off |

Backlog by priority: P0 identity/tenant, persistence, signature, dedupe, state, queue, authorization, send, window, attachments, audit, restore; P1 RAG, quote workflow, copilot, metrics, eligible coexistence; P2 marketing, internal chat, ERP, Meet. Dependencies: F2 depends on F1; F3 depends on simulated F2; F4 depends on F3; F5 depends on prior gates. Do not connect a production number before an authorized pilot. Definition of Done: code, migration, executed tests, documentation, security, observability, rollback, and review. Estimates are not contractual commitments.
