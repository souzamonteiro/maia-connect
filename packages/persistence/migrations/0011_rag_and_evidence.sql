CREATE TABLE IF NOT EXISTS tenant_rag_configs (
  tenant_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  collection_id TEXT,
  collection_name TEXT,
  top_k INTEGER NOT NULL DEFAULT 5 CHECK (top_k >= 1 AND top_k <= 20),
  min_score REAL NOT NULL DEFAULT 0.25 CHECK (min_score >= 0.0 AND min_score <= 1.0),
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
) STRICT;

CREATE TABLE IF NOT EXISTS message_evidence (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  evidence_id TEXT NOT NULL,
  document_id TEXT,
  filename TEXT NOT NULL,
  score REAL NOT NULL,
  snippet TEXT NOT NULL,
  start_line INTEGER,
  end_line INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id, id),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations(tenant_id, id),
  FOREIGN KEY (tenant_id, message_id) REFERENCES messages(tenant_id, id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_message_evidence_conv
  ON message_evidence(tenant_id, conversation_id, created_at DESC);
