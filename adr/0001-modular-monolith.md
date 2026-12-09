# ADR 0001 — Monólito modular
Status: aprovado (F0/F1). Contexto: equipe pequena e MVP rápido. Decisão: API e worker com domínio compartilhado, banco relacional como fonte de verdade. Alternativas: microsserviços ou P2P. Consequências: menor complexidade, servidor crítico; mitigar com backup, monitoramento e escala horizontal após medição. Revisar após piloto.
