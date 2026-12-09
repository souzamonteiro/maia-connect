# Roadmap e backlog
Estimativa inicial 6–8 semanas para MVP, condicionada à equipe, Meta e homologação. Cada fase exige aprovação e evidência.
| Fase | Entregas | Gate |
|---|---|---|
| F0 descoberta | processos, conta, políticas, ADRs, baseline | escopo e riscos aprovados |
| F1 fundação | workspace, CI, Compose dev, migrations, auth/RBAC, tenant, simulador | isolamento e build/test reais |
| F2 WhatsApp | webhook, inbox/outbox, mídia, status, templates, janela | T01,T02,T06,T07,T08,T10 |
| F3 humano | painel, filas, atribuição, WS, auditoria | T03,T05,T09,T16 |
| F4 IA | gateway, RAG, workflow orçamento, handoff, copiloto | T04,T12,T17 |
| F5 piloto | coexistência, operação, carga, restore, treinamento | T14,T15,T18 e aceite |

Backlog por prioridade: P0 identidade/tenant, persistência, assinatura, dedupe, estado, fila, autorização, envio, janela, anexos, auditoria, restore; P1 RAG, orçamento, copiloto, métricas, coexistência elegível; P2 marketing, chat interno, ERP, Meet. Dependências: F2 depende F1; F3 depende F2 simulada; F4 depende F3; F5 depende gates anteriores. Não conectar número produtivo antes do piloto autorizado. Definition of Done: código, migração, testes executados, documentação, segurança, observabilidade, rollback e revisão. Estimativas não são compromisso contratual.
