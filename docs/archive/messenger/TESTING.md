# Certification
Automated unit tests, integration with real PostgreSQL, E2E in two browsers, and load testing with k6 or equivalent. Synthetic data. CI runs lint, typecheck, tests, build, and dependency audit.

| Scenario | Criterion |
|---|---|
| 100 concurrent users, 10k messages | zero silent loss and visible duplication |
| 20 messages/s for 30 min | P95 persisted ACK < 200 ms on target LAN, measure hardware |
| 72 h mixed load | no critical failure or unbounded memory growth |
| Network drop / sleep | recover gaps; reconnect within 10 s after network returns |
| Offline recipient | recover all authorized messages |
| Crash after commit before ACK | retry does not duplicate |
| Worker crash after fanout | client deduplication |
| Concurrent send | consistent sequence |
| User revocation | session and WS invalidated; no new data |
| IDOR and tenant isolation | zero unauthorized access |
| XSS, CSRF, Origin WS, SQLi | malicious inputs execute no actions |
| Lab EICAR upload | quarantine and block |
| Scanner unavailable | file remains blocked |
| Disk full / DB unavailable | no false ACK; explicit failure |
| Backup and restore | verify messages, attachments, and RPO/RTO |
| WAN disconnected | LAN chat remains functional |

Record environment, version, commands, results, and evidence. 99.9% availability is a future operational goal, not an initial SLA. Independent security review before production. Do not declare tests passed without execution.
