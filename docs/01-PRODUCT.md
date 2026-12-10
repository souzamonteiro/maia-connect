# Product and Requirements
Objective: reduce response time and commercial rework without replacing human technical judgment. Personas: customer, attendant, supervisor, administrator, auditor, and marketing owner. Every user belongs to a company (tenant); permissions by department and queue. MVP: text, safe attachments, transcribed audio when enabled, history, queues, assignment, transfer, manual reply, AI/RAG with sources, quote collection, consent, templates, audit, and metrics. Excludes automatic pricing, ERP writes, mass campaigns, automatic Status/Channels publishing, and full internal chat.

| ID | Requirement | Acceptance |
|---|---|---|
| R01 | Authenticated webhook | invalid signature rejected; valid event persisted before 2xx |
| R02 | Deduplication | 100 redeliveries of the same event produce one message |
| R03 | Human handling | bot does not initiate new outbound sends after confirmed transfer |
| R04 | Authorized RAG | document from another tenant never appears |
| R05 | Quote collection | collects fields; does not invent price or lead time |
| R06 | Meta window | free-form send blocked outside window; eligible template required |
| R07 | Attachments | file not released before verification |
| R08 | Coexistence | manual app message observable when event supported; suspend AI if uncertain |
| R09 | Continuity | human operates when LLM is unavailable |
| R10 | Audit | state, permission, and send changes are traceable |
| R11 | Privacy | export and deletion per policy and legal retention |
| R12 | Marketing | opt-out blocks campaign; contact confirmation does not equal consent |

Metrics: time to first response, queue wait time, resolution, transfer rate, reopening, send failures, cost per conversation. Define baseline with Elton before pilot. Do not treat hour reduction as guaranteed savings.
