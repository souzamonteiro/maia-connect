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
 W --> Q[Redis BullMQ]
 W --> S[Private Storage & ClamAV]
```
```mermaid
flowchart TD
 subgraph VPS[Public Zone]
 N[Nginx] --> API[API & Worker]
 end
 subgraph PRIVATE[Private Zone]
 DB[(Database)]
 RED[(Redis)]
 OBJ[Files]
 end
 API --> DB
 API --> RED
 API --> OBJ
 API --> EDGE[Maia Edge or VPN]
 EDGE --> LOCAL[Ollama & Local ERP]
```
VPS or local server with controlled public HTTPS ingress. Do not expose database, Redis, Ollama, or ERP publicly. Separate environments and credentials. API and worker may share an image, not memory. Database inbox/outbox is durable; losing Redis does not lose messages. Worker recovers pending records via polling and leases. Scale by tenant/conversation while preserving decision serialization. No AI dependency for manual handling.

Target workspace: `apps/api`, `apps/worker`, `apps/web`; `packages/domain`, `contracts`, `persistence`, `identity`, `whatsapp`, `llm`, `rag`, `workflows`, `simulator`, `observability`; `migrations`, `tests`, `deploy`. Each module has a public interface and tests. Do not create separate services without an ADR.
