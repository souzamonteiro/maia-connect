# Requisitos e UX

| ID | Requisito | Aceitação |
|---|---|---|
| F01 | Login e diretório | usuário ativo acessa apenas seu tenant |
| F02 | Mensagens individuais | persistência antes de ACK e histórico paginado |
| F03 | Grupos privados e departamentos | apenas membros autorizados acessam |
| F04 | Offline | destinatário recebe histórico mesmo após remetente desligar |
| F05 | Presença e recibos | distinguir pendente, persistida, entregue, lida e falha |
| F06 | Arquivos | download apenas após scan limpo e autorização |
| F07 | Administração | criar/desativar usuário e revogar sessões/WS |
| F08 | Busca | por texto no histórico autorizado, sem vazamento |
| F09 | Notificações | contador e alertas em app aberto; push externo opcional |
| F10 | LAN | operação integral de F01–F09 sem WAN, exceto push externo |
| F11 | Acessibilidade | teclado, contraste, foco e rótulos |
| F12 | Retenção | expurgo conforme política, incluindo arquivos órfãos |

## Layout
Barra lateral: conversas, grupos, departamentos, contatos, busca. Área central: histórico, estados de entrega, anexos, compositor. Painel direito opcional: membros e arquivos. Administração separada. Interface responsiva, português brasileiro, tema claro/escuro. PWA cacheia apenas assets estáticos por padrão, não conversas sensíveis. Sem internet não significa sem conexão ao servidor LAN; mensagens não enviadas devem aparecer como pendentes ou falhas. Notificações com app fechado na LAN dependem de cliente desktop ou infraestrutura específica; não prometer Web Push offline.

## Fora do MVP
WhatsApp, ERP, chamadas, IA, federação, E2EE, compartilhamento de tela, edição colaborativa e clientes nativos. Avaliar cliente Tauri após piloto.
