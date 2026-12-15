ALTER TABLE users ADD COLUMN locale TEXT NOT NULL DEFAULT 'pt-BR' CHECK (locale IN ('pt-BR', 'en'));

CREATE TABLE IF NOT EXISTS departments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  sla_minutes INTEGER NOT NULL DEFAULT 15 CHECK (sla_minutes >= 1 AND sla_minutes <= 10080),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id, slug),
  UNIQUE(tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
) STRICT;

CREATE TABLE IF NOT EXISTS internal_notes (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  author_user_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id, id),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations(tenant_id, id),
  FOREIGN KEY (tenant_id, author_user_id) REFERENCES memberships(tenant_id, user_id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_internal_notes_conv
  ON internal_notes(tenant_id, conversation_id, created_at ASC);
