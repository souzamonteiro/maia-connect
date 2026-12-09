# Arquitetura
Monólito modular com worker separado e banco como fonte de verdade. Redis é transporte de jobs/cache, não registro definitivo de mensagens.
```mermaid
flowchart TD
 W[WhatsApp Cloud API] --> G[Webhook HTTPS]
 G --> D[(PostgreSQL inbox)]
 D --> Q[Worker de mensagens]
 Q --> O[Orquestrador e políticas]
 O --> L[Gateway LLM]
 O --> R[Maia RAG]
 O --> H[Filas humanas]
 H --> P[Painel web]
 P --> S[Serviço de envio]
 O --> S
 S --> B[(Outbox)]
 B --> W
```
Workspace planejado: apps/api, apps/worker, apps/web; packages/domain, whatsapp, llm, rag, workflows, auth, persistence, contracts, simulator; migrations, tests, deploy. Dependências apontam para interfaces do domínio; adaptadores externos não controlam estados. Eventos de UI via WebSocket autenticado; reconexão consulta API por cursor. Cada empresa tem configuração, número, departamentos, credenciais e conhecimento isolados. Começar com uma instalação piloto, sem cadastro público. Painel: lista de filas, conversa, anexos, ficha comercial, resumo, assumir/transferir/encerrar, notas internas separadas de mensagens externas. Administração: usuários, horários, políticas, modelos e documentos. Mensageria interna futura reutiliza identidade e eventos, mas não mistura conversas externas e privadas.
