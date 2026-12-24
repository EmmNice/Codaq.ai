-- Codaq module: notifications. A delivery log: no message text, masked numbers only.
CREATE TABLE IF NOT EXISTS messages (
  id text PRIMARY KEY,
  channel text NOT NULL,
  to_masked text NOT NULL,
  template text NOT NULL,
  provider text NOT NULL,
  status text NOT NULL,
  provider_message_id text,
  error text,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_created ON messages (created_at);
