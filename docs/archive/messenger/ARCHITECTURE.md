# Architecture
```mermaid
flowchart TD
  U[Web / PWA / Future Desktop] -->|HTTPS / WSS| N[Nginx]
  N --> A[Fastify API]
  A --> I[Identity / RBAC]
  A --> M[Messaging / Groups]
  A --> F[Files / Quarantine]
  M --> P[(PostgreSQL)]
  I --> P
  F --> S[Private Storage]
  F --> C[ClamAV]
  P --> W[Outbox Worker]
  W --> R[Realtime Gateway]
  R --> U
  W -. future .-> X[WhatsApp / Maia RAG / Maia Meet]
```

## Module Boundaries
Identity: authentication, sessions, users, and revocation. Directory: departments and contacts. Messaging: conversations, members, messages, and receipts. Realtime: connections, presence, and fanout; never authorizes on its own. Files: upload, quarantine, authorized download. Audit: administrative events without message content by default. Worker: outbox, retries, cleanup, and retention. Integrations: future contracts, without direct database access.

## Target Structure
```
apps/server/src/modules/{identity,directory,messaging,realtime,files,audit}
apps/web/{src,public}
apps/worker/src
packages/contracts
packages/test-support
database/migrations
deploy/nginx
tests/{unit,integration,e2e,load,security}
```

## Decisions
Single local server in pilot; encrypted external backup and UPS. Horizontal scaling only after testing; cross-instance fanout via broker when needed. `tenant_id` identifier from the start, single-tenant installation in pilot; do not declare SaaS-safe without isolation tests. AI, WhatsApp, and video conferencing out of MVP. Do not use P2P or custom cryptography. Do not confuse TLS with E2EE. Internal messages are not automatically exposed to LLMs.
