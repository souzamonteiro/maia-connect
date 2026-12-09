# WhatsApp oficial
Usar Cloud API, número de teste e Graph API versionada. Validar versão suportada, permissões, tokens, WABA, phone_number_id, assinatura e formatos na documentação Meta antes de implementar. Configuração por tenant/número com referência a segredo. GET webhook: verificar mode/token e retornar challenge. POST: HMAC SHA-256 do corpo bruto com app secret, comparação constante, limite de tamanho; validar roteamento por WABA/número cadastrado. Persistir envelope e eventos normalizados em transação; só então responder 2xx. Evento desconhecido: quarentena e alerta sem efeito comercial. Falha de banco: não confirmar recebimento.
```mermaid
sequenceDiagram
 participant M as Meta
 participant A as Webhook
 participant D as PostgreSQL
 participant W as Worker
 M->>A: Evento assinado
 A->>A: Validar assinatura e rota
 A->>D: Inserir inbox com chave única
 D-->>A: Commit
 A-->>M: HTTP 200
 W->>D: Claim com lease
 W->>D: Normalizar e registrar efeitos
```
Entrada: texto, mídia, interações, status, eventos de coexistência suportados. Mídia: baixar com credencial server-side, validar tamanho/tipo real, quarentena, scan, URL curta autorizada. Não confiar em URLs de payload. Status enviado/entregue/lido/falha: preservar eventos e não regredir estado por chegada fora de ordem; falha é evidência separada. Identidade: UUID interno; identificadores externos tipados e escopados; telefone opcional; validar suporte a BSUID e usernames antes de ativar. Nunca fundir clientes só pelo nome.

Janela de atendimento: calcular a partir da última mensagem elegível do cliente, em UTC; revalidar no despacho. Fora da janela, somente template aprovado e permitido para finalidade, idioma e destinatário; registrar opt-in/opt-out e política aplicável. Tarifas e categorias são configuração, não constantes. Não usar APIs não oficiais.

## Coexistence
Confirmar elegibilidade da conta e fluxo oficial de onboarding antes de migrar número. Testar eventos de mensagens enviadas pelo aplicativo (echo) e sincronização disponível; não presumir cobertura completa. Echo humano suspende automação e é registrado sem reenviar. Se não houver observabilidade confiável, manter IA desabilitada naquele número ou exigir atendimento exclusivamente pelo painel. Status e Canais: publicação manual; API não presumida. Cartão de contato e confirmação voluntária não provam agenda salva. Não inferir bloqueio por falha de entrega.

Checklist real: conta Meta, número teste, webhook HTTPS, assinatura, templates, mídia, opt-out, janela, limites, erros, coexistência, rollback de onboarding acordado com empresa.
