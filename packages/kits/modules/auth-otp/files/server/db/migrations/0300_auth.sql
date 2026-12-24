-- Codaq module: auth-otp. Codes and session tokens are stored only as hashes.
CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  phone text UNIQUE,
  email text UNIQUE,
  name text,
  role text NOT NULL DEFAULT 'customer',
  created_at timestamptz NOT NULL,
  last_login_at timestamptz
);
CREATE TABLE IF NOT EXISTS otp_challenges (
  id text PRIMARY KEY,
  channel text NOT NULL,
  destination text NOT NULL,
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS otp_destination_created ON otp_challenges (destination, created_at);
CREATE TABLE IF NOT EXISTS sessions (
  id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  user_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
