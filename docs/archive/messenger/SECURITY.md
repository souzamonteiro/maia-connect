# Segurança e privacidade

## Modelo de ameaças
Dispositivo comprometido, usuário interno malicioso, roubo de sessão, upload malicioso, abuso de API, acesso cruzado entre empresas, indisponibilidade e perda de disco. Servidor central é alvo de alto valor; não prometer proteção contra administrador de infraestrutura comprometido.

| Controle | Requisito |
|---|---|
| Identidade | Argon2id via biblioteca mantida; OIDC futuro; MFA para administradores antes de produção |
| Sessão | Cookie Secure HttpOnly SameSite; token opaco aleatório armazenado como hash; rotação e revogação; CSRF e validação Origin no WS |
| Autorização | RBAC + associação à conversa, verificada no servidor em cada operação; deny by default |
| Transporte | TLS com certificado confiável; sem bypass de validação |
| Arquivos | limites, MIME real, nomes aleatórios, quarentena, ClamAV atualizado; falha do scanner mantém bloqueio |
| Interface | escape de texto, CSP, sem HTML arbitrário, proteção XSS |
| Banco | SQL parametrizado, conta de privilégio mínimo, isolamento por tenant |
| Auditoria | eventos de login, revogação, alterações de membros e administração; acesso restrito; sem tokens ou conteúdo em logs |
| Infraestrutura | firewall, segmentação LAN/OT, sem portas de banco expostas, secrets fora do Git |
| Dependências | lockfile, SBOM, SCA, revisão de CVEs e atualização controlada |

Administradores gerenciam contas, mas não leem conversas privadas por padrão. Acesso excepcional exige política aprovada, justificativa e auditoria. TLS e disco criptografado não constituem E2EE. Criptografar backups e volumes, manter chaves separadas. Não usar dados reais em desenvolvimento. Definir base legal, transparência, retenção, atendimento a titulares e resposta a incidentes com responsável LGPD. Não monitorar funcionários indiscriminadamente.

## IA futura
Opt-in por conversa e permissões do solicitante; RAG com ACL; ferramentas allowlist e validação; aprovação humana para ações sensíveis; dados enviados a provedores externos somente após avaliação contratual e de privacidade.
