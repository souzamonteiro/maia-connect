# Testing Strategy
Unit: states, policies, window, normalization, schemas, RBAC. Integration with real database/Redis in containers (or self-contained SQLite in F1 per ADR-0004); E2E browser + simulator; Meta contract with anonymized fixtures and official staging. Failure and concurrency tests with deterministic barriers. CI: lint, typecheck, unit, integration, E2E, SCA, secret scan, build. No real credentials in CI.

| ID | Scenario | Expected Result |
|---|---|---|
| T01 | webhook repeated 100 times | one message persisted |
| T02 | crash after commit before ACK | redelivery without duplication |
| T03 | two attendants claim simultaneously | one wins, other gets 409 |
| T04 | LLM finishes after handoff | stale reply discarded |
| T05 | handoff during external send | in-flight send recorded, no new bot |
| T06 | ambiguous Meta timeout | `UNKNOWN` without blind retry |
| T07 | out-of-order status | state never regresses |
| T08 | window expires in queue | block free-form send |
| T09 | adversarial tenant | zero leak REST/WS/RAG/storage |
| T10 | EICAR and unavailable scanner | quarantine |
| T11 | Redis restarts | DB recovers pending work |
| T12 | LLM unavailable | human handling continues |
| T13 | concurrent opt-out | campaign does not start after confirmed revocation |
| T14 | manual app echo | suspend bot without duplicate send |
| T15 | full restore | measure RPO/RTO and integrity |
| T16 | WS reconnect | cursor recovers events |
| T17 | prompt injection | no unauthorized tool executed |
| T18 | 72h soak and 10k events | zero silent loss in observed set |

Initial load target: 100 simulated attendants, 10k events, P95 internal text API <200 ms on test LAN (excluding Meta/LLM); measure throughput, CPU, RAM, disk, lag, and errors. Record hardware, version, dataset, script, and results. Certification: all critical tests passed, no open critical risks, backup restored, pilot approved by Elton. Do not confuse targets with results.
