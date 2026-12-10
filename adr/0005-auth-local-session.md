# ADR 0005 — Local Authentication and F1 Sessions
Status: approved (F1).

## Context
The corporate OIDC provider has not yet been defined in discovery (`docs/13-DISCOVERY.md`).

## Decision
- Implement local authentication with Node.js built-in `scrypt` KDF (`node:crypto`, memory-hard with random 16-byte salt and constant-time comparison via `timingSafeEqual`), avoiding external native addons and without hardcoded default passwords.
- Store sessions in SQLite with cryptographically random tokens (only SHA-256 hash persisted), expiration, `revoked_at`, and delivery via `HttpOnly; SameSite=Lax` cookie (`Secure` in production).
- Keep the identity provider interface decoupled in `packages/identity` for future OIDC integration.
