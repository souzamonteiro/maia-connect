# Produto e requisitos
Objetivo: reduzir tempo de resposta e retrabalho comercial sem substituir decisão técnica humana. Personas: cliente, atendente, supervisor, administrador, auditor e responsável de marketing. Cada usuário pertence a uma empresa; permissões por departamento e fila. MVP: texto, anexos seguros, áudio transcrito quando habilitado, histórico, filas, atribuição, transferência, resposta manual, IA/RAG com fontes, coleta de orçamento, consentimento, templates, auditoria e métricas. Não inclui preço automático, alteração de ERP, campanhas em massa, publicação automática de Status/Canais ou chat interno completo.

| ID | Requisito | Aceitação |
|---|---|---|
| R01 | Webhook autenticado | assinatura inválida rejeitada, evento válido persistido antes de 2xx |
| R02 | Deduplicação | 100 reentregas do mesmo evento geram uma mensagem |
| R03 | Atendimento humano | bot não inicia novo envio após transferência confirmada |
| R04 | RAG autorizado | documento de outro tenant nunca aparece |
| R05 | Orçamento | coleta campos, não inventa preço ou prazo |
| R06 | Janela Meta | envio livre bloqueado fora da janela; template elegível exigido |
| R07 | Anexos | arquivo não liberado antes de verificação |
| R08 | Coexistence | mensagem manual observável quando evento suportado; suspender IA em caso de dúvida |
| R09 | Continuidade | humano opera quando LLM indisponível |
| R10 | Auditoria | mudanças de estado, permissões e envios rastreáveis |
| R11 | Privacidade | exportação e exclusão conforme política e retenção legal |
| R12 | Marketing | opt-out bloqueia campanha; confirmação de contato não equivale a consentimento |

Métricas: tempo até primeira resposta, tempo em fila, resolução, taxa de transferência, reabertura, falhas de envio, custo por atendimento. Definir baseline com Elton antes do piloto. Não tratar redução de horas como economia garantida.
