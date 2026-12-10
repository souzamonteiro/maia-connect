# Deployment and Operations
Pilot: dedicated Linux server, 4 vCPU, 8 GB RAM, 256 GB SSD as a starting point subject to load and file volume. UPS and separate backup. Docker Compose with nginx, api, worker, postgres, clamav. Only HTTPS reachable on administrative VLAN; OT networks do not access directly. Internal DNS and trusted corporate CA on clients. Images pinned by version/digest; no default secrets. No CDN, external fonts, or cloud services dependency for LAN chat.

## Runbook
1. Inventory users, OSes, VLANs, AD, and file volume.
2. Provision host, firewall, TLS, storage, and secrets.
3. Apply migrations, create admin via one-time procedure, and enable MFA.
4. Test readiness, authentication, messages, and attachments in staging.
5. Restore backup in an isolated environment before pilot.
6. Release to a small group, collect metrics, and expand after sign-off.

PostgreSQL backup with WAL/PITR and coordinated file snapshots; encrypted offsite copy; verify integrity and restore monthly. RPO 5 min and RTO 30 min are targets to validate, not guarantees. Monitor disk space, latency, connections, login failures, outbox age, scanner, and backups. Alerts via independent channel. Upgrades via staging, backup, compatible migration, and rollback plan. During unavailability use approved alternative channel; chat is not an industrial safety system.
