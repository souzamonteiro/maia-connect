# Data and Protocol
## Entities
All business entities have `tenant_id`; composite foreign keys prevent cross-tenant references. UUIDs for identities, UTC timestamps.

| Entity | Essential Fields |
|---|---|
| users | id, tenant_id, login, password_hash, status, role |
| sessions | id, user_id, token_hash, expires_at, revoked_at |
| departments | id, name |
| conversations | id, type, title, next_seq |
| memberships | conversation_id, user_id, role, joined_seq, left_seq |
| messages | id, conversation_id, sender_id, client_id, seq, body, created_at |
| receipts | conversation_id, user_id, delivered_seq, read_seq |
| attachments | id, uploader_id, storage_key, sha256, size, mime, scan_status |
| message_attachments | message_id, attachment_id |
| outbox | id, event_type, payload, attempts, next_attempt_at, processed_at |
| audit_events | id, actor_id, action, target_id, result, timestamp |

Unique `(tenant_id, conversation_id, seq)` and `(tenant_id, sender_id, client_id)`. Indexes for history, members, and pending outbox. Versioned migrations. Message and file retention defined with the company.

## API v1
`POST /auth/login`, `POST /auth/logout`, `GET /me`; `GET /directory`; `GET/POST /conversations`; `POST/DELETE /conversations/:id/members/:userId`; `GET /conversations/:id/messages?after_seq=0&limit=100`; `POST /conversations/:id/messages`; `POST /conversations/:id/receipts`; `POST /files`; `GET /files/:id`; `GET /admin/users`; `POST /admin/users`; `PATCH /admin/users/:id`; `GET /health/live` and `/health/ready` (internal details protected).

Messages: `{client_id, body, attachment_ids}`. Response `201` after commit, or `200` on identical retry; `409` if same key with different content. `401` without session, `403/404` per hiding policy, `413` size, `429` rate limit. Validate schema for all inputs.

## Delivery
```mermaid
sequenceDiagram
 participant C as Client
 participant A as API
 participant D as PostgreSQL
 participant W as Worker
 participant R as Recipient
 C->>A: POST message + client_id
 A->>D: transaction: authorization, seq, message, outbox
 D-->>A: commit
 A-->>C: Persisted ACK
 W->>D: consume outbox
 W-->>R: event message.created
 R->>A: delivered/read receipt
```

Monotonic sequence per conversation, allocated under transactional lock. WebSocket events are at-least-once notifications; client deduplicates by `message_id` and fetches gaps via REST. On reconnect, sync from last cursor, including after sleep. Monotonic receipts, bounded by authorized history. Persisted does not mean delivered or read. Ephemeral presence with heartbeat and TTL; never infer read from presence. Worker uses leases/retry with backoff and monitored dead-letter queue; event duplication is tolerated. Revalidate membership and session before each event push. History after group join/leave follows explicit policy, defaulting to no access to messages prior to join and no access after revocation.
