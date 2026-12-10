# State Machine and Human Handling
```mermaid
stateDiagram-v2
 [*] --> AI_ACTIVE
 AI_ACTIVE --> QUEUED: transfer
 QUEUED --> HUMAN_ACTIVE: claim
 HUMAN_ACTIVE --> QUEUED: transfer dept
 HUMAN_ACTIVE --> AI_ACTIVE: explicit return
 AI_ACTIVE --> CLOSED: resolve
 HUMAN_ACTIVE --> CLOSED: close
 CLOSED --> AI_ACTIVE: new message per policy
```
Persisted, versioned states; queue claim via transactional conditional update, one owner at a time. Every transition generates an audit event. Transfer cancels pending generation and invalidates replies by epoch/version; worker checks state immediately before sending, serializing decisions per conversation. An external send already in flight cannot be undone: record it and show the attendant. While `QUEUED`, only deterministic queue notice, no autonomous reply. `HUMAN_ACTIVE` allows copilot as draft only. Customer can request a human at any time. Transfer on lack of evidence, complaint, negotiation, tool error, explicit request, or policy. Do not use LLM self-confidence as the sole criterion.

Queue by department, business hours, priority, and age; supervisor can reassign with reason. Outside business hours, inform forecast per configuration, without inventing lead times. Summary includes facts, pending items, sources, and transfer reason; history remains available. Internal notes are never sent to WhatsApp. Closing records resolution; new message reopens per policy. Configurable SLA and escalation.
