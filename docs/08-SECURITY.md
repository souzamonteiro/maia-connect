# Security and LGPD
Threat model: hostile internet, malicious customer, compromised operator, adversarial tenant, malicious file, prompt injection, unavailable vendor, and privileged administrator. Trust boundaries: Meta/webhook, browser/API, worker/providers, private network, storage, and backups.

| Threat | Control | Test |
|---|---|---|
| Fake webhook | HMAC raw body, registered route | tampered signature rejected |
| IDOR/tenant leak | session-derived tenant, scoped queries, per-resource ACL, composite foreign keys | cross-tenant matrix REST/WS/files/RAG |
| Stolen session | HttpOnly Secure SameSite cookies, admin MFA, revocation | logout and deactivation invalidate WS |
| XSS/CSRF | escaping, CSP, CSRF/origin token | inert payloads |
| SSRF | egress allowlist, fixed URLs, block unauthorized internal networks | adversarial redirects and DNS |
| Malware | quarantine, fail-closed scan, limits | EICAR and offline scanner |
| Prompt injection | restricted tools and ACL outside the model | hostile document executes no action |
| Secrets | secret store, rotation, redacted logs | repo and log scan |
| Abuse | per-tenant/user rate limits, quotas | load and isolation |
| Data loss | consistent encrypted SQLite snapshots, attachment recovery, tested restore | recovery drill |

Restrict access to the SQLite data directory, including the database, WAL, SHM, and backup files, to authorized service and operations accounts. Apply the same tenant authorization to exports and recovery tools.

Media & attachment pipeline (`packages/media`, `apps/api/src/media-routes.ts`, migration `0012_media_and_exports.sql`, T10): inspects real magic bytes (blocking ELF/PE/Mach-O executables, HTML/SVG/scripts, and MIME mismatches), enforces `MEDIA_MAX_BYTES`, stores clean and quarantined files in isolated subdirectories outside the web root with randomized UUID filenames (`0640`), scans via ClamAV `clamd` (`zINSTREAM`) fail-closed (any scanner error or infection quarantines the file and refuses download), and serves `CLEAN` files exclusively through short-lived HMAC-SHA256 signed tokens (`/v1/media/:id/download?token=...`) with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store`.

TLS HTTPS/WSS; no custom cryptography. Do not promise E2EE on a server that processes messages. OIDC preferred; if local credentials, Argon2id/scrypt, admin MFA, secure recovery, no default password. RBAC deny-by-default: attendant authorized queue, supervisor department, admin configuration, auditor events. Separate content access from administrative access. Append-only audit logs with restricted access and protected export; do not log tokens, full payloads, or prompts by default. SBOM, lockfile, SCA, secret scan, and dependency review. Critical findings block release until approved mitigation.

LGPD: the company defines purpose, legal basis, retention, and rights; formalize controller/processor roles and vendors. Minimize data, document export/correction/deletion policy, backup retention, and legal hold. Marketing consent separate from support and from saved-contact declarations. Incident: contain, preserve evidence, assess impact, and notify responsible parties per applicable law. Validate with legal/DPO; this is not legal advice.
