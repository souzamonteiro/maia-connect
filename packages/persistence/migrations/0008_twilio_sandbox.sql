ALTER TABLE channels ADD COLUMN transport TEXT CHECK (transport IS NULL OR (provider = 'whatsapp' AND transport = 'twilio'));
ALTER TABLE outbox ADD COLUMN delivery_status TEXT CHECK (delivery_status IN ('queued', 'sent', 'delivered', 'read'));
ALTER TABLE outbox ADD COLUMN delivery_failed INTEGER NOT NULL DEFAULT 0 CHECK (delivery_failed IN (0, 1));

CREATE UNIQUE INDEX idx_outbox_twilio_message ON outbox (tenant_id, message_id) WHERE provider = 'twilio';
