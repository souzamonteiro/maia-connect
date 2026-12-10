# Maia Connect
**Connect People. Connect Knowledge. Connect Business.**

Maia Connect is a [Maia Platform](https://www.maiaplatform.org/) product. Its operator interface and customer-facing workflows are designed for localization. Project documentation is maintained in English.

Engineering project v1.0 (specification), initial product 0.1.0. First pilot client: label manufacturing industry. Generic multi-tenant platform; WhatsApp first, Messenger later. Currently in local simulation/development (not yet certified for production).

## Getting Started
1. Read `AGENTS.md` and `docs/00-INDEX.md`.
2. Execute F0 discovery and approve ADRs. Implement F1 only after approval.
3. Use the local simulator before connecting a real number. No real messages without authorization.
4. Open one PR per phase with tests, evidence, and risks. Codex reviews before merge.

Run the API and worker directly on Node.js 24 LTS with SQLite on one host. Use native systemd services for Linux deployments and reuse existing HTTPS ingress, including Maia Edge where available. Docker is out of scope. See [Deployment and Operations](docs/09-OPERATIONS.md) for the pilot topology and [Architecture](docs/02-ARCHITECTURE.md) for platform integrations.

Documents in `docs/archive` are historical, not normative. In case of conflict, numbered documents and current contracts prevail; record divergences in ADRs. Commercial license not yet defined; keep private.
