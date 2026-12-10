CREATE TABLE whatsapp_webhook_receipts (
  digest TEXT PRIMARY KEY CHECK (length(digest) = 64),
  unrouted_count INTEGER NOT NULL CHECK (unrouted_count >= 0),
  received_at TEXT NOT NULL
) STRICT;
