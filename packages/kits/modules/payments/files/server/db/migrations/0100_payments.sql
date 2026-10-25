-- Codaq module: payments. Amounts are integer minor units (kobo, pesewas, cents).
CREATE TABLE IF NOT EXISTS payments (
  id text PRIMARY KEY,
  reference text NOT NULL UNIQUE,
  provider text NOT NULL,
  purpose text NOT NULL,
  purpose_id text NOT NULL,
  user_id text,
  amount_minor bigint NOT NULL,
  currency text NOT NULL,
  status text NOT NULL,
  refunded_minor bigint NOT NULL DEFAULT 0,
  provider_transaction_id text,
  channel text,
  customer_email text,
  customer_phone text,
  description text,
  metadata text,
  failure_reason text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  paid_at timestamptz,
  fulfilled_at timestamptz
);
CREATE INDEX IF NOT EXISTS payments_purpose ON payments (purpose, purpose_id);
CREATE INDEX IF NOT EXISTS payments_status_created ON payments (status, created_at);
-- One row per provider event: the primary key makes webhook processing idempotent.
CREATE TABLE IF NOT EXISTS payment_events (
  id text PRIMARY KEY,
  provider text NOT NULL,
  reference text,
  kind text NOT NULL,
  received_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS refunds (
  id text PRIMARY KEY,
  payment_id text NOT NULL,
  reference text NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  amount_minor bigint NOT NULL,
  currency text NOT NULL,
  status text NOT NULL,
  provider_refund_id text,
  reason text,
  created_by text,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS refunds_payment ON refunds (payment_id);
