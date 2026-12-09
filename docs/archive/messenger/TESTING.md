# Homologação

Testes automatizados unitários, integração com PostgreSQL real, E2E em dois navegadores e carga com k6 ou equivalente. Dados sintéticos. CI executa lint, typecheck, testes, build e auditoria de dependências.

| Cenário | Critério |
|---|---|
| 100 usuários simultâneos, 10 mil mensagens | zero perda silenciosa e duplicação visível |
| 20 mensagens/s durante 30 min | P95 ACK persistido < 200 ms na LAN alvo, medir hardware |
| 72 h de carga mista | sem falha crítica ou crescimento de memória sem limite |
| Queda de rede / suspensão | recuperar lacunas; reconectar em até 10 s após rede disponível |
| Destinatário offline | recuperar todas as mensagens autorizadas |
| Crash após commit antes do ACK | retry não duplica |
| Crash do worker após fanout | deduplicação no cliente |
| Envio concorrente | sequência consistente |
| Revogação de usuário | sessão e WS invalidados; sem novos dados |
| IDOR e isolamento tenant | zero acesso não autorizado |
| XSS, CSRF, Origin WS, SQLi | entradas maliciosas não executam ações |
| Upload EICAR em laboratório | quarentena e bloqueio |
| Scanner indisponível | arquivo permanece bloqueado |
| Disco cheio / banco indisponível | sem ACK falso; falha explícita |
| Backup e restauração | verificar mensagens, anexos e RPO/RTO |
| WAN desconectada | chat LAN continua funcional |

Registrar ambiente, versão, comandos, resultados e evidências. Disponibilidade 99,9% é objetivo operacional futuro, não SLA inicial. Revisão independente de segurança antes de produção. Não declarar testes aprovados sem execução.
