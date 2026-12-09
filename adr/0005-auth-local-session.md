# ADR 0005 — Autenticação local e sessões F1
Status: aprovado (F1).

## Contexto
O provedor OIDC corporativo ainda não foi definido na descoberta (`docs/13-DISCOVERY.md`).

## Decisão
- Implementar autenticação local com KDF `scrypt` nativo do Node.js (`node:crypto`, memória-hard com sal aleatório de 16 bytes e comparação em tempo constante via `timingSafeEqual`), evitando addons nativos externos e sem senhas padrão hardcoded.
- Armazenar sessões no SQLite com token aleatório criptográfico (apenas hash SHA-256 persistido), expiração, `revoked_at` e entrega via cookie `HttpOnly; SameSite=Lax` (`Secure` em produção).
- Manter interface de provedor de identidade desacoplada em `packages/identity` para futura integração OIDC.
