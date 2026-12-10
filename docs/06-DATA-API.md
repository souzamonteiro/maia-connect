# Data and Internal Contracts
Use internal UUIDs, mandatory `tenant_id` for tenant-owned data, UTC timestamps stored as ISO 8601 text, and composite foreign keys where defined to constrain tenant-owned references. SQLite tenant isolation relies on session-derived tenant identity, resource authorization, tenant-scoped queries, and negative isolation tests. See ADR 0004. Forward-only migrations with backup and expand/contract strategy. Do not store secrets in regular tables.
```mermaid
erDiagram
 TENANT ||--o{ USER : owns
 TENANT ||--o{ CONTACT : owns
 TENANT ||--o{ CHANNEL : owns
 CONTACT ||--o{ IDENTITY : has
 CONTACT ||--o{ CONVERSATION : opens
 CHANNEL ||--o{ CONVERSATION : routes
 CONVERSATION ||--o{ MESSAGE : contains
 CONVERSATION ||--o{ ASSIGNMENT : tracks
 MESSAGE ||--o{ ATTACHMENT : has
 MESSAGE ||--o{ OUTBOX : dispatches
 TENANT ||--o{ INBOX : receives
 TENANT ||--o{ AUDIT : records
 CONTACT ||--o{ CONSENT : grants
```
| Entity | Key Fields & Constraints |
|---|---|
| tenant | id, slug unique, settings, status |
| user/membership | id, tenant, role, department, active, identity_subject |
| channel | tenant, provider, external_account, external_number, secret_ref; unique external route |
| contact/identity | UUID, type, value, scope, verified; unique tenant+provider+scope+type+value |
| conversation | tenant, channel, contact, state, epoch, seq, assigned_user, last_customer_at |
| message | tenant, conversation, seq, direction, actor, body, provider_id, client_request_id, timestamps |
| assignment | tenant, conversation, user, start/end; partial index for one active |
| inbox/outbox | event_key, payload, state, attempts, lease, epoch, next_attempt, error_code |
| attachment | tenant, object_key, hash, size, mime, scan_state, retention_until |
| consent | purpose, status, source, recorded_at, evidence, revoked_at |
| audit | actor, action, resource, result, correlation_id, timestamp; append-only |
| workflow_instance | definition_version, fields JSON, state, revision |

Internal API `/v1`: `GET conversations?cursor&queue`; `GET conversations/{id}/messages?after`; `POST conversations/{id}/claim`, `/handoff`, `/release`, `/resume`, `/close`, `/messages`; `GET attachments/{id}`; `POST contacts/{id}/consents`; `GET audit` (`auditor` role); `GET metrics` (`supervisor`); `GET /health/live` and `/health/ready`. `POST` commands require `Idempotency-Key`, `expected_epoch` for authority changes; `409` conflict, `403` forbidden, `404` resource not visible, `422` validation, `429` rate limit. Tenant derived from session, never from an arbitrary header. Opaque cursor and stable ordering. `problem+json` errors without sensitive data. Authenticated WebSocket, events with cursor, tenant, and resource id; revalidate access and session, never broadcast content to users without ACL. Full OpenAPI contract is an F1/F3 deliverable; examples in `contracts/`.
