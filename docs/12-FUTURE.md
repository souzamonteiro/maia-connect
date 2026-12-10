# Modular Evolution
0.2 Messenger: reuse identity, ACL, messages, attachments, and events; private/group/department conversations, presence, offline delivery via server, persistent ACK, cursor, PWA, and future desktop. LAN without internet with local server; server is a single point of failure to mitigate. Never mix internal and external messages without explicit authorization. Historical requirements in `archive/messenger`.
0.3 Assistant: corporate chat with ACL RAG, sources, authorized tools, without indiscriminate access to private messages.
0.4 Meetings: Maia Meet integration via contract to validate; authorized rooms, invites, and signaling; recording only with policy.
0.5 Automation: ERP/CRM adapters, events, versioned workflows, human approval for write actions, idempotency, and reconciliation.
Marketing: editorial calendar, AI drafts, human review, templates and consent, segmentation, opt-out, limits, and metrics. Status/Channels published manually; do not use unofficial automation. Coexistence is not guaranteed. Separate campaigns from support and comply with current Meta policy.
```mermaid
flowchart TD
 C[Core Identity & Events] --> W[WhatsApp 0.1]
 C --> M[Messenger 0.2]
 C --> A[Assistant 0.3]
 C --> V[Meetings 0.4]
 C --> E[Automation 0.5]
 W --> K[Future Marketing]
```
