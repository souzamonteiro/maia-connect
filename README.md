# Maia Connect
**Connect People. Connect Knowledge. Connect Business.**

Engineering project v1.0 (specification), initial product 0.1.0. First pilot client: label manufacturing industry. Generic multi-tenant platform; WhatsApp first, Messenger later. Currently in local simulation/development (not yet certified for production).

## Getting Started
1. Read `AGENTS.md` and `docs/00-INDEX.md`.
2. Execute F0 discovery and approve ADRs. Implement F1 only after approval.
3. Use the local simulator before connecting a real number. No real messages without authorization.
4. Open one PR per phase with tests, evidence, and risks. Codex reviews before merge.

Proposed stack: supported Node.js LTS, TypeScript strict, Fastify, SQLite (`node:sqlite` for self-contained F1 per ADR-0004; PostgreSQL for multi-node/production), Redis/BullMQ (acceleration only, never source of truth), WebSocket, responsive web frontend, Nginx, Docker Compose, ClamAV, private storage, Ollama/remote adapters. Pin versions and lockfile in F1.

Documents in `docs/archive` are historical, not normative. In case of conflict, numbered documents and current contracts prevail; record divergences in ADRs. Commercial license not yet defined; keep private.
