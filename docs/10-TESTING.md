# Estratégia de testes
Unitários: estados, políticas, janela, normalização, schemas, RBAC. Integração com PostgreSQL/Redis reais em containers; E2E browser + simulador; contrato Meta com fixtures anonimizadas e staging oficial. Testes de falha e concorrência com barreiras determinísticas. CI: lint, typecheck, unit, integration, E2E, SCA, secret scan, build. Sem credenciais reais no CI.
| ID | Cenário | Resultado esperado |
|---|---|---|
| T01 | webhook repetido 100 vezes | uma mensagem persistida |
| T02 | crash após commit antes do ACK | reentrega sem duplicação |
| T03 | dois atendentes assumem juntos | um vence, outro 409 |
| T04 | LLM termina após handoff | resposta obsoleta descartada |
| T05 | handoff durante envio externo | envio em curso registrado, nenhum novo bot |
| T06 | timeout ambíguo Meta | UNKNOWN sem retry cego |
| T07 | status fora de ordem | estado não regride |
| T08 | janela expira na fila | bloquear envio livre |
| T09 | tenant adversário | zero vazamento REST/WS/RAG/storage |
| T10 | EICAR e scanner indisponível | quarentena |
| T11 | Redis reinicia | DB recupera pendências |
| T12 | LLM indisponível | atendimento humano continua |
| T13 | opt-out concorrente | campanha não inicia após revogação confirmada |
| T14 | echo app manual | suspender bot sem duplicar envio |
| T15 | restore completo | medir RPO/RTO e integridade |
| T16 | reconexão WS | cursor recupera eventos |
| T17 | prompt injection | nenhuma ferramenta indevida |
| T18 | 72h soak e 10 mil eventos | zero perda silenciosa no conjunto observado |

Carga inicial: 100 atendentes simulados, 10 mil eventos, P95 API interna texto <200 ms em LAN de teste (excluir Meta/LLM), medir throughput, CPU, RAM, disco, lag e erros. Registrar hardware, versão, dataset, script e resultados. Homologação: todos testes críticos aprovados, nenhum risco crítico aberto, backup restaurado, piloto com aprovação Elton. Não confundir metas com resultados.
