# Maia Connect
**Connect People. Connect Knowledge. Connect Business.**

Projeto de engenharia v1.0 (especificação), produto inicial 0.1.0. Primeiro cliente piloto: indústria de etiquetas. Plataforma genérica multiempresa; WhatsApp primeiro, Messenger depois. Não é software executável nem homologado.

## Começar
1. Leia AGENTS.md e docs/00-INDEX.md.
2. Execute levantamento F0 e aprove ADRs. Implemente F1 somente após aprovação.
3. Use simulador local antes de conectar número real. Nenhum envio real sem autorização.
4. Abra PR por fase com testes, evidências e riscos. Codex revisa antes do merge.

Stack proposta: Node.js LTS suportado, TypeScript strict, Fastify, PostgreSQL, Redis/BullMQ (aceleração, nunca fonte de verdade), WebSocket, frontend web responsivo, Nginx, Docker Compose, ClamAV, armazenamento privado, Ollama/adaptadores remotos. Fixar versões e lockfile na F1.

Documentos em docs/archive são histórico, não normativos. Em conflito, os documentos numerados e contratos atuais prevalecem; registre divergências em ADR. Licença comercial ainda não definida; manter privado.
