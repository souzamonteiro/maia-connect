# Implantação e operação
Ambientes dev, staging e produção isolados. Compose com nginx, api, worker, postgres, redis, clamav e storage privado. Imagens fixadas por versão/digest, usuário não root, healthchecks, volumes persistentes, limites de recursos, rede interna; só 443 público. Configuração por secrets; .env.example sem valores reais. HTTPS válido para webhook; Maia Edge/VPN para Ollama e ERP local. Sem internet, WhatsApp indisponível; painel pode operar sobre histórico local se acessível. Não prometer envio offline externo.
```mermaid
flowchart LR
 DEV[Dev e simulador] --> CI[CI testes e scans]
 CI --> STG[Staging número teste]
 STG --> G{Aprovação humana}
 G --> PROD[Produção piloto]
 PROD --> OBS[Métricas e alertas]
 OBS --> R[Runbooks e rollback]
```
Runbook: verificar readiness, lag inbox/outbox, erros Meta, UNKNOWN, filas, latência, disco, scan, LLM e DB. Se Meta falhar, pausar envios, preservar fila, revalidar janela ao retomar. Se LLM falhar, encaminhar humano. Se Redis falhar, polling DB. Se scanner falhar, manter quarentena. Se banco falhar, não confirmar webhook; restaurar e reconciliar. Se suspeita de vazamento, revogar sessões/tokens, isolar, preservar evidência e acionar responsável. Backup PostgreSQL com WAL/PITR e arquivos consistentes, cópia externa cifrada, teste de restore mensal. Metas RPO 5 min/RTO 30 min dependem de infraestrutura e teste. Deploy: backup, migração compatível, smoke test, canário, rollback de imagem; migração irreversível exige plano de restauração. SLO inicial 99,9% do serviço próprio, medir dependências separadamente. Dimensionamento inicial a validar: 4 vCPU/8–16 GB RAM para app e DB piloto; LLM separado, storage conforme volume. Não é benchmark.
