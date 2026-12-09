CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('whatsapp', 'simulator')),
  external_account TEXT NOT NULL,
  external_number TEXT NOT NULL,
  secret_ref TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE(provider, external_account, external_number),
  UNIQUE(tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
) STRICT;

CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  display_name TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id, id),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
) STRICT;

CREATE TABLE IF NOT EXISTS contact_identities (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('whatsapp', 'simulator')),
  scope TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('phone_e164', 'bsuid', 'username', 'simulator_id')),
  value TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0 CHECK (verified IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id, provider, scope, type, value),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts(tenant_id, id)
) STRICT;

CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('BOT', 'QUEUED', 'HUMAN', 'CLOSED')),
  epoch INTEGER NOT NULL DEFAULT 1 CHECK (epoch >= 1),
  seq INTEGER NOT NULL DEFAULT 0 CHECK (seq >= 0),
  assigned_user_id TEXT,
  department TEXT,
  last_customer_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(tenant_id, id),
  FOREIGN KEY (tenant_id, channel_id) REFERENCES channels(tenant_id, id),
  FOREIGN KEY (tenant_id, contact_id) REFERENCES contacts(tenant_id, id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_conversations_tenant_updated
  ON conversations(tenant_id, updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS assignments (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations(tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_assignments_active_one
  ON assignments(tenant_id, conversation_id)
  WHERE ended_at IS NULL;

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  actor TEXT NOT NULL CHECK (actor IN ('customer', 'bot', 'human', 'system', 'app_echo')),
  body TEXT NOT NULL,
  provider_message_id TEXT,
  client_request_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id, id),
  UNIQUE(tenant_id, conversation_id, seq),
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations(tenant_id, id)
) STRICT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_req
  ON messages(tenant_id, conversation_id, client_request_id)
  WHERE client_request_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS inbox (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  account TEXT NOT NULL,
  event_key TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('PENDING', 'PROCESSING', 'PROCESSED', 'QUARANTINED', 'FAILED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  lease_owner TEXT,
  lease_until TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(provider, account, event_key),
  FOREIGN KEY (tenant_id) REFERENCES tenants(id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_inbox_poll
  ON inbox(state, next_attempt_at);

CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  expected_epoch INTEGER NOT NULL,
  provider TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('PENDING', 'SENDING', 'ACCEPTED', 'UNKNOWN', 'FAILED', 'CANCELLED')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL,
  lease_owner TEXT,
  lease_until TEXT,
  provider_message_id TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (tenant_id, conversation_id) REFERENCES conversations(tenant_id, id),
  FOREIGN KEY (tenant_id, message_id) REFERENCES messages(tenant_id, id)
) STRICT;

CREATE INDEX IF NOT EXISTS idx_outbox_poll
  ON outbox(state, next_attempt_at);
