# ADR 0006 — Porta de Canal Agnóstica (Simulador vs. Meta Cloud API)
Status: aprovado.

## Contexto
O desenvolvimento e os testes funcionais ocorrem integralmente em modo simulado (`WHATSAPP_MODE=simulator`) antes da integração com a Meta Cloud API oficial. É essencial evitar acoplamento do worker, motor de conversa e workflows ao simulador.

## Decisão
- Definir interfaces agnósticas de transporte e normalização em `@maia/domain` (`OutboundDispatchResult`, `ChannelOutboundTransport`, `NormalizedInboundEvent`).
- O worker (`apps/worker`) despacha `outbox` através de um registro por `provider` (`'simulator' | 'whatsapp'`), sem conhecer detalhes do simulador ou da Graph API.
- O tratamento de `expected_epoch`, `UNKNOWN` em timeout ambíguo e idempotência permanece no núcleo transacional (`@maia/persistence`).

## Consequências
- A futura integração com a Meta Cloud API (F2) implementa `ChannelOutboundTransport` e um endpoint de webhook assinado que grava no mesmo `inbox`, sem reescrever `apps/worker`, `packages/llm` ou `workflow_instances`.
