# Evolução modular
0.2 Messenger: reutilizar identidade, ACL, mensagens, anexos e eventos; conversas privadas/grupos/departamentos, presença, entrega offline via servidor, ACK persistente, cursor, PWA e desktop futuro. LAN sem internet com servidor local; servidor é ponto de falha a mitigar. Não misturar mensagens internas e externas sem autorização explícita. Requisitos históricos em archive/messenger.
0.3 Assistant: chat corporativo com RAG ACL, fontes, ferramentas autorizadas, sem acesso indiscriminado a mensagens privadas.
0.4 Meetings: integração Maia Meet via contrato a validar; salas autorizadas, convites e sinalização; gravação somente com política.
0.5 Automation: adaptadores ERP/CRM, eventos, workflows versionados, aprovação humana para ações de escrita, idempotência e reconciliação.
Marketing: calendário editorial, rascunhos IA, revisão humana, templates e consentimento, segmentação, opt-out, limites e métricas. Status/Canais publicados manualmente; não usar automação não oficial. Coexistence não é garantida. Separar campanhas de atendimento e respeitar política Meta atual.
```mermaid
flowchart TD
 C[Core identidade e eventos] --> W[WhatsApp 0.1]
 C --> M[Messenger 0.2]
 C --> A[Assistant 0.3]
 C --> V[Meetings 0.4]
 C --> E[Automation 0.5]
 W --> K[Marketing futuro]
```
