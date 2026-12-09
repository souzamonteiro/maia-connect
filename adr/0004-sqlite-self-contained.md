# ADR 0004 — Persistência autocontida com SQLite (F1)
Status: aprovado (F1).

## Contexto
Para viabilizar desenvolvimento e testes autocontidos sem dependências externas (PostgreSQL, Redis, Docker), decidiu-se utilizar SQLite na F1 através do módulo nativo `node:sqlite` (`DatabaseSync`, Node.js 24 LTS).

## Decisão
- Usar `node:sqlite` com modo `WAL`, `PRAGMA foreign_keys = ON`, tabelas `STRICT` e transações `BEGIN IMMEDIATE` para serialização de `epoch`, `sequence` e leases de worker.
- Manter o worker com polling transacional diretamente no SQLite, sem Redis/BullMQ na F1.
- Isolar todo acesso SQL em `packages/persistence` atrás de repositórios tipados e interfaces de domínio, preservando portabilidade futura para PostgreSQL.

## Divergências e Limitações Conhecidas
- Em relação a `docs/06-DATA-API.md`: SQLite não possui `Row-Level Security` (RLS) nativo nem roles de banco sem `BYPASSRLS`.
- Mitigação na F1: derivação estrita de `tenant_id` a partir da sessão autenticada, repositórios escopados por `tenant_id`, chaves estrangeiras compostas `(tenant_id, id)` no schema SQLite e testes negativos cross-tenant obrigatórios.
- Revisar esta decisão antes de escala multi-nó ou homologação em produção (F5).
