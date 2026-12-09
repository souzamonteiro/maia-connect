# Arquitetura

```mermaid
flowchart TD
  U[Web / PWA / Desktop futuro] -->|HTTPS / WSS| N[Nginx]
  N --> A[API Fastify]
  A --> I[Identity / RBAC]
  A --> M[Messaging / Groups]
  A --> F[Files / Quarantine]
  M --> P[(PostgreSQL)]
  I --> P
  F --> S[Storage privado]
  F --> C[ClamAV]
  P --> W[Outbox worker]
  W --> R[Realtime gateway]
  R --> U
  W -. futuro .-> X[WhatsApp / Maia RAG / Maia Meet]
```

## Limites de módulos
Identity: autenticação, sessões, usuários e revogação. Directory: departamentos e contatos. Messaging: conversas, membros, mensagens e recibos. Realtime: conexões, presença e fanout; nunca autoriza por conta própria. Files: upload, quarentena, download autorizado. Audit: eventos administrativos sem conteúdo de mensagens por padrão. Worker: outbox, retries, limpeza e retenção. Integrations: contratos futuros, sem acesso direto ao banco.

## Estrutura alvo
```
apps/server/src/modules/{identity,directory,messaging,realtime,files,audit}
apps/web/{src,public}
apps/worker/src
packages/contracts
packages/test-support
database/migrations
deploy/nginx
tests/{unit,integration,e2e,load,security}
```

## Decisões
Servidor local único no piloto; backup externo criptografado e UPS. Escala horizontal só após testes; fanout entre instâncias via broker quando necessário. Identificador tenant_id desde o início, instalação single-tenant no piloto; não declarar SaaS seguro sem testes de isolamento. IA, WhatsApp e videoconferência fora do MVP. Não usar P2P nem criptografia própria. Não confundir TLS com E2EE. Mensagens internas não são disponibilizadas a LLMs automaticamente.
