# Segurança e LGPD
Modelo de ameaça: internet hostil, cliente malicioso, operador comprometido, tenant adversário, arquivo malicioso, prompt injection, fornecedor indisponível e administrador privilegiado. Fronteiras: Meta/webhook, navegador/API, worker/provedores, rede privada, armazenamento e backups.
| Ameaça | Controle | Teste |
|---|---|---|
| Webhook falso | HMAC raw body, rota cadastrada | assinatura alterada rejeitada |
| IDOR/tenant leak | ACL por recurso, FK composta, RLS | matriz cross-tenant REST/WS/arquivos/RAG |
| Sessão roubada | cookies HttpOnly Secure SameSite, MFA admin, revogação | logout e desativação invalidam WS |
| XSS/CSRF | escaping, CSP, token CSRF/origin | payloads inertes |
| SSRF | egress allowlist, URLs fixas, bloquear redes internas não autorizadas | redirecionamento e DNS adversos |
| Malware | quarentena, scan fail-closed, limites | EICAR e scanner offline |
| Prompt injection | ferramentas restritas e ACL fora do modelo | documento hostil não executa ação |
| Segredos | secret store, rotação, logs redigidos | scan de repo e logs |
| Abuso | rate limits por tenant/usuário, quotas | carga e isolamento |
| Perda de dados | backup cifrado, PITR, restauração | exercício de recuperação |

TLS HTTPS/WSS; sem criptografia própria. Não prometer E2EE no servidor que processa mensagens. OIDC preferido; se credenciais locais, Argon2id, MFA administrativo, recuperação segura, sem senha padrão. RBAC deny-by-default: atendente fila autorizada, supervisor departamento, admin configuração, auditor eventos. Separar acesso a conteúdo de acesso administrativo. Logs de auditoria append-only com acesso restrito e exportação protegida; não registrar tokens, payloads completos ou prompts por padrão. SBOM, lockfile, SCA, secret scan e revisão de dependências. Correções críticas bloqueiam release até mitigação aprovada.

LGPD: empresa define finalidade, base legal, retenção e direitos; formalizar papéis controlador/operador e fornecedores. Minimizar dados, política de exportação/correção/exclusão, retenção de backups e legal hold documentados. Consentimento marketing separado de atendimento e de declaração de contato salvo. Incidente: conter, preservar evidências, avaliar impacto e comunicar responsáveis conforme legislação aplicável. Validar com jurídico/DPO; não é parecer legal.
