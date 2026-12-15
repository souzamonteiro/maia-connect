ALTER TABLE outbox ADD COLUMN delivery_error_code TEXT;
ALTER TABLE outbox ADD COLUMN last_status_at TEXT;
ALTER TABLE messages ADD COLUMN template_name TEXT;
ALTER TABLE messages ADD COLUMN template_language TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_outbox_whatsapp_message
  ON outbox (tenant_id, message_id)
  WHERE provider = 'whatsapp';

CREATE INDEX IF NOT EXISTS idx_outbox_provider_msg_id
  ON outbox (tenant_id, provider, provider_message_id)
  WHERE provider_message_id IS NOT NULL;
