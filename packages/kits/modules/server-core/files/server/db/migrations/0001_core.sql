-- Codaq module: server-core. Rate-limit windows (identifiers are hashed).
CREATE TABLE IF NOT EXISTS rate_limits (
  id text PRIMARY KEY,
  hits integer NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limits_expires ON rate_limits (expires_at);
