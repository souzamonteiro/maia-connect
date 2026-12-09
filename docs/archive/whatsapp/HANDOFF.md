# Máquina de estados e atendimento humano
```mermaid
stateDiagram-v2
 [*] --> AI_ACTIVE
 AI_ACTIVE --> QUEUED: transferência
 QUEUED --> HUMAN_ACTIVE: assumir
 HUMAN_ACTIVE --> QUEUED: transferir setor
 HUMAN_ACTIVE --> AI_ACTIVE: devolver explicitamente
 AI_ACTIVE --> CLOSED: resolver
 HUMAN_ACTIVE --> CLOSED: encerrar
 CLOSED --> AI_ACTIVE: nova mensagem conforme política
```
Estados persistidos, versionados; assumir fila por atualização condicional transacional, um responsável por vez. Cada transição gera evento de auditoria. Transferência cancela geração pendente e invalida respostas por epoch/version; worker verifica estado imediatamente antes do envio, serializando decisões por conversa. Envio externo já iniciado não pode ser desfeito: registrar e mostrar ao atendente. Enquanto QUEUED, somente aviso determinístico de fila, sem resposta autônoma. HUMAN_ACTIVE permite copiloto somente como rascunho. Cliente pode pedir humano a qualquer momento. Transferir por falta de evidência, reclamação, negociação, erro de ferramenta, pedido explícito ou política. Não usar autoconfiança do LLM como único critério.

Fila por departamento, horário, prioridade e antiguidade; supervisor pode reatribuir com motivo. Fora do horário, informar previsão conforme configuração, sem inventar prazo. Resumo inclui fatos, pendências, fontes e motivo de transferência; histórico permanece disponível. Notas internas nunca são enviadas ao WhatsApp. Encerramento registra resolução; nova mensagem reabre conforme política. SLA e escalonamento configuráveis.
