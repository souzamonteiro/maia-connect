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

The simulator worker claims simulator items exclusively. Official Meta WhatsApp inbox processing, monotonic delivery progression, 24-hour UTC customer service window enforcement (with template fallback), bounded `429 Retry-After` retries, `UNKNOWN` handling on ambiguous timeouts, and outbound sending via `MetaWhatsAppAdapter` (`packages/whatsapp`) are implemented and covered by fixture/emulator integration tests (`tests/integration/whatsapp-cloud-api.test.ts`). Media download/ClamAV scanning and live certification against a real Meta test number remain pending.

## Meta Cloud API–compatible simulator (`WHATSAPP_MODE=whatsapp_simulator`)

When a live Meta Business Account / WABA is unavailable during development or demonstrations, `WHATSAPP_MODE=whatsapp_simulator` runs the real `GET/POST /webhooks/whatsapp` ingress (including `X-Hub-Signature-256` verification) and the real `MetaWhatsAppAdapter` against an in-process Graph API emulator (`/_emulator/graph/:version/:phoneNumberId/messages`). Operator-authenticated routes under `/v1/whatsapp-emulator/*` inject signed Meta webhook envelopes, inspect the simulated customer phone stream, simulate expired 24-hour service windows, and inject `429`, timeout (`UNKNOWN`), delivery failure, or out-of-order status callbacks. Emulator endpoints are strictly omitted in production `WHATSAPP_MODE=whatsapp`. Switching to a real Meta WABA requires only configuration (`WHATSAPP_MODE=whatsapp`, `WHATSAPP_GRAPH_BASE_URL=https://graph.facebook.com`, real credentials, and the tenant's `WABA_ID` and `phone_number_id`), followed by live test-number validation.

Default API port is `3210` (avoiding collision with Maia Chat on `3080`). Set `TRUST_PROXY=10.77.0.1` (or the VPS proxy IP) when publishing behind Maia Edge.

## Twilio WhatsApp Sandbox

The Twilio Sandbox is an alternate development channel. It accepts inbound text and sends human replies within the customer service window. Use a separate SQLite database for Sandbox traffic. The simulator and Meta Cloud API remain available in their own modes.

### Configure the Sandbox

1. Activate the Sandbox in Twilio Console. On the designated test phone, scan the join QR code or send the join message shown in the Console.
2. Build Maia Connect and provision an operator in an active test tenant. For a fresh isolated database, `node scripts/seed-dev.mjs` creates the `piloto` tenant and a local supervisor. Protect the printed password. Run the seed with the same `SQLITE_PATH` as the services.
3. Set `WHATSAPP_MODE=twilio`, `TWILIO_ACCOUNT_SID`, `TWILIO_SANDBOX_NUMBER` (E.164 with the leading plus), `TWILIO_AUTH_TOKEN` (primary account token), and `TWILIO_PUBLIC_ORIGIN` (the public HTTPS origin, with no trailing slash) in the service environment. Set `COOKIE_SECURE=true` for the HTTPS operator console. Keep the auth token in the service environment and use the same database for both processes.
4. With those environment variables loaded, run `node scripts/register-twilio-sandbox.mjs piloto` once. Start the API and worker with `npm run start:api` and `npm run start:worker`.
5. Use the existing HTTPS ingress, such as Maia Edge. Forward the webhook paths and their query strings verbatim. In Sandbox Configuration, set **When a message comes in** to `https://<public-host>/webhooks/twilio/whatsapp` with method **POST**. The worker sets the correlated status callback URL on each outbound request. It does not depend on the Console's default status callback.
6. In the authorized staging test, send a text message from the joined phone, sign in to Maia Connect, claim the queued conversation, and reply. Check that the message displays the callback delivery state.

The webhook validates Twilio's signature against the configured public URL and the complete form, verifies the account and destination, and persists its inbox row before returning empty TwiML. Inbound messages deduplicate by Message SID. Unsupported attachments are quarantined. Replies are sent by the worker via Twilio Messaging API version `2010-04-01`. Before POST, it verifies the inbound Message resource, checks the provider timestamp against the 24-hour window, and rechecks the route, lease, and conversation epoch. Signed callbacks are scoped to the correlated outbox row, account, sender, and recipient. Delivery progress is monotonic and failure evidence is tracked separately. Ambiguous sends stay UNKNOWN until a correlated callback resolves them. Explicit rejections and failed lookups are shown to the operator.

The Sandbox scope is human-operated text. Approved template sending, attachment processing, bot automation, and certification against a live provider are separate work.
