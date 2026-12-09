# Implantação e operação

Piloto: servidor Linux dedicado, 4 vCPU, 8 GB RAM, SSD 256 GB como ponto de partida sujeito a carga e volume de arquivos. UPS e backup separado. Docker Compose com nginx, api, worker, postgres, clamav. Somente HTTPS acessível na VLAN administrativa; redes OT não acessam diretamente. DNS interno e CA corporativa confiável nos clientes. Imagens fixadas por versão/digest; nenhum segredo padrão. Sem dependência de CDN, fontes externas ou serviços cloud para chat LAN.

## Runbook
1. Inventariar usuários, sistemas operacionais, VLANs, AD e volume de arquivos.
2. Provisionar host, firewall, TLS, armazenamento e secrets.
3. Aplicar migrações, criar administrador por procedimento de uso único e habilitar MFA.
4. Testar readiness, autenticação, mensagens e anexos em ambiente de homologação.
5. Restaurar backup em ambiente isolado antes do piloto.
6. Liberar grupo pequeno, coletar métricas e expandir após aceite.

Backup PostgreSQL com WAL/PITR e snapshots coordenados de arquivos; cópia criptografada fora do host; verificar integridade e restauração mensal. RPO 5 min e RTO 30 min são metas a validar, não garantias. Monitorar espaço, latência, conexões, falhas de login, idade da outbox, scanner e backups. Alertas por canal independente. Atualização com staging, backup, migração compatível e plano de rollback. Em indisponibilidade usar canal alternativo aprovado; chat não é sistema de segurança industrial.
