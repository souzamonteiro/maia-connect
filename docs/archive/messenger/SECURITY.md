# Security and Privacy
## Threat Model
Compromised device, malicious insider, session hijacking, malicious upload, API abuse, cross-tenant access, unavailability, and disk loss. Central server is a high-value target; do not promise protection against a compromised infrastructure administrator.

| Control | Requirement |
|---|---|
| Identity | Argon2id via maintained library; future OIDC; MFA for administrators before production |
| Session | Secure HttpOnly SameSite cookie; random opaque token stored as hash; rotation and revocation; CSRF and Origin validation on WS |
| Authorization | RBAC + conversation membership, verified server-side on every operation; deny by default |
| Transport | TLS with trusted certificate; no validation bypass |
| Files | limits, real MIME, random names, quarantine, updated ClamAV; scanner failure keeps block |
| Interface | text escaping, CSP, no arbitrary HTML, XSS protection |
| Database | parameterized SQL, least-privilege account, tenant isolation |
| Audit | login events, revocation, member changes, and admin actions; restricted access; no tokens or content in logs |
| Infrastructure | firewall, LAN/OT segmentation, no exposed DB ports, secrets outside Git |
| Dependencies | lockfile, SBOM, SCA, CVE review, and controlled updates |

Administrators manage accounts, but do not read private conversations by default. Exceptional access requires approved policy, justification, and audit. TLS and encrypted disk do not constitute E2EE. Encrypt backups and volumes, keep keys separate. Do not use real data in development. Define legal basis, transparency, retention, data subject requests, and incident response with LGPD owner. Do not monitor employees indiscriminately.

## Future AI
Per-conversation opt-in and requester permissions; ACL RAG; allowlisted tools and validation; human approval for sensitive actions; data sent to external providers only after contractual and privacy assessment.
