# Official WhatsApp
Use Cloud API, test number, and versioned Graph API. Validate supported version, permissions, tokens, WABA, `phone_number_id`, signature, and formats in Meta documentation before implementing. Per-tenant/number configuration with secret reference. GET webhook: verify mode/token and return challenge. POST: HMAC SHA-256 of raw body with app secret, constant-time comparison, size limit; validate routing by registered WABA/number. Persist envelope and normalized events in a transaction; only then respond 2xx. Unknown event: quarantine and alert without commercial effect. Database failure: do not acknowledge receipt.
```mermaid
sequenceDiagram
 participant M as Meta
 participant A as Webhook
 participant D as Database
 participant W as Worker
 M->>A: Signed event
 A->>A: Validate signature & route
 A->>D: Insert inbox with unique key
 D-->>A: Commit
 A-->>M: HTTP 200
 W->>D: Claim with lease
 W->>D: Normalize & record effects
```
Inbound: text, media, interactions, statuses, supported coexistence events. Media: download with server-side credentials, validate real size/type, quarantine, scan, short-lived authorized URL. Do not trust payload URLs. Sent/delivered/read/failed statuses: preserve events and never regress state on out-of-order arrival; failure is separate evidence. Identity: internal UUID; typed and scoped external identifiers; optional phone; validate BSUID and usernames support before enabling. Never merge customers by name alone.

Customer service window: compute from the last eligible customer message in UTC; revalidate at dispatch. Outside the window, only approved templates permitted for purpose, language, and recipient; record opt-in/opt-out and applicable policy. Pricing and categories are configuration, not constants. Do not use unofficial APIs.

## Coexistence
Confirm account eligibility and official onboarding flow before migrating a number. Test app-originated message events (echo) and available sync; do not assume complete coverage. Human echo suspends automation and is recorded without resending. If reliable observability is unavailable, keep AI disabled on that number or require handling exclusively through the web panel. Status and Channels: manual publishing; API not assumed. Contact card and voluntary confirmation do not prove a saved address book entry. Do not infer blocking from delivery failure.

Real checklist: Meta account, test number, HTTPS webhook, signature, templates, media, opt-out, window, limits, errors, coexistence, onboarding rollback agreed with the company.

## F2 webhook ingress

The API exposes `GET/POST /webhooks/whatsapp` in `WHATSAPP_MODE=whatsapp`. Supply `WHATSAPP_APP_SECRET` and `WHATSAPP_VERIFY_TOKEN` through the API service environment. This slice supports one Meta application per API process. Register each active channel with the WABA ID as its external account and Meta's phone number ID as its external number. The public ingress must preserve request bytes, require HTTPS, and use a log format for this route that omits the query string so verification tokens stay out of logs.

Signed batches up to 1 MiB map to registered active routes. SQLite migration 0007 stores the receipt digest and unrouted count. The transaction also stores minimized text and status events in the inbox. Unsupported routed events are quarantined with minimized metadata. Unknown or inactive routes add to the receipt quarantine count without assigning a tenant. The API emits warning counts for new quarantines and responds only after commit. The digest preserves receipt identity without retaining the raw envelope.

The simulator worker claims simulator items exclusively. WhatsApp inbox processing, delivery progression, customer-window enforcement, media, and outbound sending are pending. Keep this ingress in fixture or authorized staging use until those parts are complete.
