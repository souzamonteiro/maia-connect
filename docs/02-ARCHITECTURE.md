# Architecture
Modular monolith with API and worker processes; database as authority. Replaceable external adapters. Dependencies point inward to the domain; domain does not import Fastify, BullMQ, or SDKs. Frontend uses REST for commands and WebSocket for notifications; reconciles via REST cursor after reconnect.
```mermaid
flowchart LR
 C[WhatsApp Customer] --> M[Meta Cloud API]
 M --> G[Nginx & Webhook]
 G --> A[Fastify API]
 A --> P[(Database)]
 P --> W[Inbox & Outbox Worker]
 W --> E[Conversation Engine]
 E --> L[LLM Gateway]
 E --> R[Maia RAG]
 E --> P
 W --> M
 H[Web Attendant] --> A
 A --> H
 W --> S[Private Storage & ClamAV]
```
```mermaid
flowchart TD
 subgraph VPS[Public Zone]
 N[Nginx] --> API[API & Worker]
 end
 subgraph PRIVATE[Private Zone]
 DB[(Database)]
 OBJ[Files]
 end
 API --> DB
 API --> OBJ
 API --> EDGE[Maia Edge or VPN]
 EDGE --> LOCAL[Ollama & Local ERP]
```
Run the API and worker as separate processes on a single host with controlled HTTPS ingress. Keep SQLite, inference, and ERP access private and separate environment data and credentials. The worker recovers durable inbox and outbox records through SQLite polling and leases. Measure throughput and writer contention on the intended host. Manual handling remains available when inference is unavailable.

## Maia Platform integration

- Reuse Maia Edge HTTPS ingress for private hosting when available.
- Integrate Maia RAG in F4 after validating tenant and document ACLs, versioned citations, and document removal through its private API.
- Evaluate Maia Chat's inference gateway for structured-output compatibility and private access. Keep direct Ollama available for local simulation.

Target workspace: `apps/api`, `apps/worker`, `apps/web`; `packages/domain`, `contracts`, `persistence`, `identity`, `whatsapp`, `llm`, `rag`, `workflows`, `simulator`, `observability`; `migrations`, `tests`, `deploy`. Each module has a public interface and tests. Do not create separate services without an ADR.
