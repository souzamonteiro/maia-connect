# Dados e contratos internos
UUIDs internos, tenant_id obrigatório, UTC timestamptz, FKs compostas tenant+id para impedir referências cruzadas. RLS como defesa adicional com contexto transacional e role sem bypass; testes negativos. Migrações forward-only com backup e estratégia expand/contract. Não armazenar segredos em tabelas comuns.
```mermaid
erDiagram
 TENANT ||--o{ USER : owns
 TENANT ||--o{ CONTACT : owns
 TENANT ||--o{ CHANNEL : owns
 CONTACT ||--o{ IDENTITY : has
 CONTACT ||--o{ CONVERSATION : opens
 CHANNEL ||--o{ CONVERSATION : routes
 CONVERSATION ||--o{ MESSAGE : contains
 CONVERSATION ||--o{ ASSIGNMENT : tracks
 MESSAGE ||--o{ ATTACHMENT : has
 MESSAGE ||--o{ OUTBOX : dispatches
 TENANT ||--o{ INBOX : receives
 TENANT ||--o{ AUDIT : records
 CONTACT ||--o{ CONSENT : grants
```
| Entidade | Campos principais e restrições |
|---|---|
| tenant | id, slug unique, settings, status |
| user/membership | id, tenant, role, department, active, identity_subject |
| channel | tenant, provider, external_account, external_number, secret_ref; rota externa única |
| contact/identity | UUID, tipo, valor, escopo, verificado; unique tenant+provider+scope+type+value |
| conversation | tenant, channel, contact, state, epoch, seq, assigned_user, last_customer_at |
| message | tenant, conversation, seq, direction, actor, body, provider_id, client_request_id, timestamps |
| assignment | tenant, conversation, user, start/end; índice parcial para uma ativa |
| inbox/outbox | event_key, payload, state, attempts, lease, epoch, next_attempt, error_code |
| attachment | tenant, object_key, hash, size, mime, scan_state, retention_until |
| consent | purpose, status, source, recorded_at, evidence, revoked_at |
| audit | actor, action, resource, result, correlation_id, timestamp; append-only |
| workflow_instance | definition_version, fields JSONB, state, revision |

API interna /v1: GET conversations?cursor&queue; GET conversations/{id}/messages?after; POST conversations/{id}/claim, /handoff, /release, /resume, /close, /messages; GET attachments/{id}; POST contacts/{id}/consents; GET audit (role auditor); GET metrics (supervisor); GET /health/live e /health/ready. POST comandos exigem Idempotency-Key, expected_epoch para mudanças de autoridade; 409 conflito, 403 proibido, 404 recurso não visível, 422 validação, 429 limite. Tenant derivado de sessão, nunca de header arbitrário. Cursor opaco e ordenação estável. Erros problem+json sem dados sensíveis. WebSocket autenticado, eventos com cursor, tenant e resource id; revalidar acesso e sessão, não transmitir conteúdo a usuários sem ACL. Contrato OpenAPI completo é entrega F1/F3; exemplos em contracts.
