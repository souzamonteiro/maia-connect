# ADR 0006 — Channel-Agnostic Port (Simulator vs. Meta Cloud API)
Status: approved.

## Context
Development and functional testing take place entirely in simulated mode (`WHATSAPP_MODE=simulator`) prior to official Meta Cloud API integration. It is essential to avoid coupling the worker, conversation engine, and workflows to the simulator.

## Decision
- Define provider-agnostic transport and normalization interfaces in `@maia/domain` (`OutboundDispatchResult`, `ChannelOutboundTransport`).
- The worker (`apps/worker`) dispatches `outbox` items through a registry keyed by `provider` (`'simulator' | 'whatsapp'`), without knowing details of the simulator or the Graph API.
- Handling of `expected_epoch`, `UNKNOWN` on ambiguous timeout, and idempotency remains in the transactional core (`@maia/persistence`).

## Consequences
- Future Meta Cloud API integration (F2) implements `ChannelOutboundTransport` and a signed webhook endpoint writing to the same `inbox`, without rewriting `apps/worker`, `packages/llm`, or `workflow_instances`.

## Meta Cloud API Adapter and Compatible Emulator

`packages/whatsapp` implements `MetaWhatsAppAdapter` (`ChannelOutboundTransport`, `provider = 'whatsapp'`) and `MetaCloudApiEmulator`. In `WHATSAPP_MODE=whatsapp_simulator`, the API mounts both the real HMAC-signed `/webhooks/whatsapp` ingress and the local Graph API emulator so development and demonstrations exercise the exact Meta Cloud API JSON and webhook contracts. In production (`WHATSAPP_MODE=whatsapp`), emulator routes are disabled and `WHATSAPP_GRAPH_BASE_URL` must use HTTPS (`https://graph.facebook.com`). Migration `0009_whatsapp_cloud_api.sql` adds WhatsApp outbox uniqueness, provider message ID indexing, separate delivery error evidence, and template columns for out-of-window sends. Live certification against a real Meta WABA test number remains a required gate before production launch.

## Twilio Sandbox

The Twilio Sandbox is an optional development transport for WhatsApp. Channels retain the WhatsApp provider and specify the Twilio transport. Each transport owns its signature and request format. The Twilio adapter uses the official Twilio Node.js SDK 6.4.0 (MIT) for webhook signature validation and Node.js fetch for bounded Messaging API requests. Migration 0008 adds channel transport selection and outbox delivery metadata. The SQLite inbox and outbox remain authoritative, and staging validation with a joined test phone is required before claiming provider interoperability.
