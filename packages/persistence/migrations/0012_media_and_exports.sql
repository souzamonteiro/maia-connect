-- Additive migration 0012: configurable workflow stages/routing, ERP/system data exports, and media/ClamAV attachment pipeline (T10)

ALTER TABLE workflow_definitions ADD COLUMN stages_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE workflow_definitions ADD COLUMN target_department TEXT;
ALTER TABLE workflow_definitions ADD COLUMN handoff_department TEXT;
ALTER TABLE workflow_definitions ADD COLUMN export_on_complete INTEGER NOT NULL DEFAULT 1;

ALTER TABLE workflow_instances ADD COLUMN exported_at TEXT;

CREATE TABLE IF NOT EXISTS workflow_export_destinations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  target_url TEXT NOT NULL,
  signing_secret TEXT NOT NULL,
  trigger_on_complete INTEGER NOT NULL DEFAULT 1,
  trigger_on_handoff INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
) STRICT;

CREATE TABLE IF NOT EXISTS workflow_export_deliveries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  destination_id TEXT,
  conversation_id TEXT NOT NULL,
  workflow_instance_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('workflow.completed', 'workflow.handoff', 'workflow.manual_export')),
  idempotency_key TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('PENDING', 'DELIVERED', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  http_status INTEGER,
  last_error TEXT,
  next_attempt_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  UNIQUE(tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations(tenant_id, id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_workflow_export_deliveries_poll
  ON workflow_export_deliveries(state, next_attempt_at);

CREATE INDEX IF NOT EXISTS idx_workflow_export_deliveries_tenant
  ON workflow_export_deliveries(tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS media_attachments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  message_id TEXT,
  provider TEXT NOT NULL,
  provider_media_id TEXT,
  filename TEXT NOT NULL,
  declared_mime TEXT,
  detected_mime TEXT,
  size_bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  storage_rel_path TEXT NOT NULL,
  scan_status TEXT NOT NULL CHECK (scan_status IN ('PENDING', 'CLEAN', 'INFECTED', 'QUARANTINED', 'SCAN_FAILED')),
  scan_detail TEXT,
  quarantine_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id) REFERENCES tenants(id),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations(tenant_id, id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_media_attachments_conv
  ON media_attachments(tenant_id, conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_conversations_tenant_updated
  ON conversations(tenant_id, updated_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_contact_identities_lookup
  ON contact_identities(tenant_id, contact_id, created_at ASC);
