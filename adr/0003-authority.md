# ADR 0003 — Deterministic Authority
Status: approved (F0/F1). State and epoch in database; LLM does not decide permissions. Serialize dispatch and handoff, treat ambiguous send as UNKNOWN. Rejected alternative: bot and human sending independently. Consequence: stricter transactional discipline, does not guarantee external cancellation.
