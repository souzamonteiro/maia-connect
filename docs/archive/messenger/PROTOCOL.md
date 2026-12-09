# Dados e protocolo

## Entidades
Todas as entidades empresariais têm tenant_id; chaves estrangeiras compostas impedem referências cruzadas. UUIDs para identidades, timestamps UTC.

| Entidade | Campos essenciais |
|---|---|
| users | id, tenant_id, login, password_hash, status, role |
| sessions | id, user_id, token_hash, expires_at, revoked_at |
| departments | id, name |
| conversations | id, type, title, next_seq |
| memberships | conversation_id, user_id, role, joined_seq, left_seq |
| messages | id, conversation_id, sender_id, client_id, seq, body, created_at |
| receipts | conversation_id, user_id, delivered_seq, read_seq |
| attachments | id, uploader_id, storage_key, sha256, size, mime, scan_status |
| message_attachments | message_id, attachment_id |
| outbox | id, event_type, payload, attempts, next_attempt_at, processed_at |
| audit_events | id, actor_id, action, target_id, result, timestamp |

Unique (tenant_id, conversation_id, seq) e (tenant_id, sender_id, client_id). Índices para histórico, membros e outbox pendente. Migrações versionadas. Retenção de mensagens e arquivos definida com a empresa.

## API v1
POST /auth/login, POST /auth/logout, GET /me; GET /directory; GET/POST /conversations; POST/DELETE /conversations/:id/members/:userId; GET /conversations/:id/messages?after_seq=0&limit=100; POST /conversations/:id/messages; POST /conversations/:id/receipts; POST /files; GET /files/:id; GET /admin/users; POST /admin/users; PATCH /admin/users/:id; GET /health/live e /health/ready (detalhes internos protegidos).

Mensagens: {client_id, body, attachment_ids}. Resposta 201 após commit, ou 200 para repetição idêntica; 409 se mesma chave com conteúdo diferente. 401 sem sessão, 403/404 conforme política de ocultação, 413 tamanho, 429 limite. Validar schema de todas as entradas.

## Entrega
```mermaid
sequenceDiagram
 participant C as Cliente
 participant A as API
 participant D as PostgreSQL
 participant W as Worker
 participant R as Destinatário
 C->>A: POST mensagem + client_id
 A->>D: transação: autorização, seq, mensagem, outbox
 D-->>A: commit
 A-->>C: ACK persistido
 W->>D: consumir outbox
 W-->>R: evento message.created
 R->>A: recibo delivered/read
```

Sequência monotônica por conversa, alocada sob lock transacional. Eventos WebSocket são notificações pelo menos uma vez; cliente deduplica por message_id e busca lacunas via REST. Ao reconectar, sincronizar a partir do último cursor, inclusive após suspensão. Recibos monotônicos, limitados ao histórico autorizado. Persistido não significa entregue nem lido. Presença efêmera com heartbeat e TTL; nunca inferir leitura por presença. Worker usa leases/retry com backoff e fila de falhas monitorada; duplicação de eventos é tolerada. Revalidar associação e sessão antes de cada envio de evento. Histórico após entrada/saída de grupo segue política explícita, padrão sem acesso a mensagens anteriores à entrada e sem acesso após revogação.
