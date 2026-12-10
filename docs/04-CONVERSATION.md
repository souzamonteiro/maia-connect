# State Machine and Reliability
States: `BOT`, `QUEUED`, `HUMAN`, `CLOSED`. New contact creates a `BOT` conversation only if automation is enabled; otherwise `QUEUED`. Assignment and state are transactional. `epoch` field is incremented on every authority change. Supervisor can reassign; human explicitly returns conversation to bot. New message in `CLOSED` reopens per policy. Customer can request a human at any time. Timeout, low evidence, complaint, billing, or price/lead-time request triggers queue.
```mermaid
stateDiagram-v2
 [*] --> BOT
 [*] --> QUEUED
 BOT --> QUEUED: handoff
 QUEUED --> HUMAN: claim
 HUMAN --> QUEUED: release
 HUMAN --> BOT: resume explicit
 HUMAN --> CLOSED: close
 BOT --> CLOSED: resolved
 CLOSED --> QUEUED: reopen manual
 CLOSED --> BOT: reopen policy
```
```mermaid
sequenceDiagram
 participant B as Bot worker
 participant D as Database
 participant H as Human
 B->>D: Read epoch 7 and state BOT
 B->>B: Generate reply
 H->>D: Request handoff & increment epoch
 B->>D: Validate epoch before creating outbox
 D-->>B: Reject stale reply
 H->>D: Claim & human send
```
Invariants: one active assignment; only authorized member sends; every message has an idempotency key; local order via monotonic `sequence`; `epoch` and state checked when creating outbox and at dispatch. Serialize dispatch and handoff per conversation using lock/lease with fencing and timeout. Handoff prevents new bot dispatches; an already-started external send may arrive later and must be recorded and shown to the operator. Do not promise cancellation of a message already accepted by Meta. On ambiguous timeout after an external call, mark `UNKNOWN`, do not retry blindly; reconcile status when possible or route to review. Do not promise external exactly-once.

Inbox: `unique(provider, account, event_key)`, minimized payload, `attempts`, `next_attempt`, `lease_until`, `status`. Outbox: `PENDING`, `SENDING`, `ACCEPTED`, `UNKNOWN`, `FAILED`, `CANCELLED`; retry with jitter for proven transient failures; `429` respects `Retry-After`; permanent errors go to review queue. Recover expired lease distinguishing internal processing from ambiguous external send. Redis only signals work. Manual messages use `client_request_id` and return the same response on retry. WebSocket does not confirm persistence; ACK only after commit. Per-conversation cursor and pagination to recover missed events.
