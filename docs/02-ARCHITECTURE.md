# Arquitetura
Monólito modular com processos API e worker; banco como autoridade. Adaptadores externos substituíveis. Dependências apontam para domínio; domínio não importa Fastify, BullMQ ou SDKs. Frontend usa REST para comandos e WebSocket para notificações; reconcilia pelo cursor REST após reconexão.
```mermaid
flowchart LR
 C[Cliente WhatsApp] --> M[Meta Cloud API]
 M --> G[Nginx e webhook]
 G --> A[API Fastify]
 A --> P[(PostgreSQL)]
 P --> W[Worker inbox e outbox]
 W --> E[Motor de conversa]
 E --> L[Gateway LLM]
 E --> R[Maia RAG]
 E --> P
 W --> M
 H[Atendente web] --> A
 A --> H
 W --> Q[Redis BullMQ]
 W --> S[Armazenamento privado e ClamAV]
```
```mermaid
flowchart TD
 subgraph VPS[Zona pública]
 N[Nginx] --> API[API e worker]
 end
 subgraph PRIVATE[Zona privada]
 DB[(PostgreSQL)]
 RED[(Redis)]
 OBJ[Arquivos]
 end
 API --> DB
 API --> RED
 API --> OBJ
 API --> EDGE[Maia Edge ou VPN]
 EDGE --> LOCAL[Ollama e ERP local]
```
VPS ou servidor local com ingresso HTTPS público controlado. Não publicar banco, Redis, Ollama ou ERP. Separar ambientes e credenciais. API e worker podem compartilhar imagem, não memória. PostgreSQL inbox/outbox é durável; Redis perdido não perde mensagens. Worker recupera registros pendentes por polling e leases. Escalar por tenant/conversa mantendo serialização de decisões. Sem dependência de IA para atendimento manual.

Workspace alvo: apps/api, apps/worker, apps/web; packages/domain, contracts, persistence, identity, whatsapp, llm, rag, workflows, simulator, observability; migrations, tests, deploy. Cada módulo possui interface pública e testes. Não criar serviços separados sem ADR.
