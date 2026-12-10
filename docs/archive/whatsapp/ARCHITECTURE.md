# Architecture
Modular monolith with separate worker and database as source of truth. Redis is a job/cache transport, not the definitive message record.
```mermaid
flowchart TD
 W[WhatsApp Cloud API] --> G[HTTPS Webhook]
 G --> D[(PostgreSQL inbox)]
 D --> Q[Message Worker]
 Q --> O[Orchestrator & Policies]
 O --> L[LLM Gateway]
 O --> R[Maia RAG]
 O --> H[Human Queues]
 H --> P[Web Panel]
 P --> S[Send Service]
 O --> S
 S --> B[(Outbox)]
 B --> W
```
Planned workspace: `apps/api`, `apps/worker`, `apps/web`; `packages/domain`, `whatsapp`, `llm`, `rag`, `workflows`, `auth`, `persistence`, `contracts`, `simulator`; `migrations`, `tests`, `deploy`. Dependencies point to domain interfaces; external adapters do not control state. UI events via authenticated WebSocket; reconnect queries API by cursor. Each company has isolated configuration, number, departments, credentials, and knowledge. Start with a single pilot installation, without public sign-up. Panel: queue list, conversation, attachments, commercial sheet, summary, claim/transfer/close, internal notes separate from external messages. Administration: users, hours, policies, models, and documents. Future internal messaging reuses identity and events, but never mixes external and private conversations.
