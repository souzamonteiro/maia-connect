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
