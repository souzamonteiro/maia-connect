# Máquina de estados e confiabilidade
Estados: BOT, QUEUED, HUMAN, CLOSED. Novo contato cria conversa BOT apenas se automação habilitada; caso contrário QUEUED. Atribuição e estado são transacionais. Campo epoch incrementado em toda mudança de autoridade. Supervisor pode reatribuir; humano devolve explicitamente ao bot. Mensagem nova em CLOSED reabre conforme política. Cliente pode pedir humano a qualquer momento. Timeout, baixa evidência, reclamação, financeiro ou pedido de preço/prazo disparam fila.
```mermaid
stateDiagram-v2
 [*] --> BOT
 [*] --> QUEUED
 BOT --> QUEUED: handoff
 QUEUED --> HUMAN: claim
 HUMAN --> QUEUED: release
 HUMAN --> BOT: resume explicit
 HUMAN --> CLOSED: close
 BOT --> CLOSED: resolved
 CLOSED --> QUEUED: reopen manual
 CLOSED --> BOT: reopen policy
```
```mermaid
sequenceDiagram
 participant B as Bot worker
 participant D as Banco
 participant H as Humano
 B->>D: Ler epoch 7 e estado BOT
 B->>B: Gerar resposta
 H->>D: Solicitar handoff e incrementar epoch
 B->>D: Validar epoch antes de criar outbox
 D-->>B: Rejeitar resposta obsoleta
 H->>D: Claim e envio humano
```
Invariantes: uma atribuição ativa; somente membro autorizado envia; toda mensagem possui chave idempotente; ordem local por sequence monotônica; epoch e estado conferidos ao criar outbox e no despacho. Serializar despacho e handoff por conversa usando lock/lease com fencing e timeout. Handoff impede novos despachos bot; envio externo já iniciado pode chegar depois, deve ser registrado e mostrado ao operador. Não prometer cancelamento de mensagem já aceita pela Meta. Em timeout ambíguo após chamada externa, marcar UNKNOWN, não repetir cegamente; reconciliar status quando possível ou encaminhar revisão. Não prometer exactly-once externo.

Inbox: unique(provider, account, event_key), payload minimizado, attempts, next_attempt, lease_until, status. Outbox: PENDING, SENDING, ACCEPTED, UNKNOWN, FAILED, CANCELLED; retry com jitter para falhas comprovadamente transitórias; 429 respeita Retry-After; erros permanentes para fila de revisão. Recuperar lease expirado com distinção entre processamento interno e envio externo ambíguo. Redis apenas sinaliza trabalho. Mensagens manuais usam client_request_id e retornam mesma resposta em repetição. WebSocket não confirma persistência; ACK só após commit. Cursor por conversa e paginação para recuperar eventos perdidos.
