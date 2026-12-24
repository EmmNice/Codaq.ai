-- Rotating savings groups. Amounts in minor units. Unique keys stop double contributions and double payouts.
CREATE TABLE IF NOT EXISTS ajo_groups (
  id text PRIMARY KEY,
  name text NOT NULL,
  invite_code text NOT NULL UNIQUE,
  organizer_id text NOT NULL,
  contribution_minor bigint NOT NULL,
  currency text NOT NULL,
  frequency text NOT NULL,
  start_date text NOT NULL,
  members_max integer NOT NULL,
  fee_bp integer NOT NULL,
  status text NOT NULL,
  current_round integer NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS ajo_members (
  group_id text NOT NULL,
  user_id text NOT NULL,
  display_name text NOT NULL,
  phone text NOT NULL,
  position integer,
  bank_code text,
  account_number text,
  account_name text,
  joined_at timestamptz NOT NULL,
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX IF NOT EXISTS ajo_members_user ON ajo_members (user_id);
CREATE TABLE IF NOT EXISTS ajo_contributions (
  id text PRIMARY KEY,
  group_id text NOT NULL,
  round integer NOT NULL,
  user_id text NOT NULL,
  amount_minor bigint NOT NULL,
  method text NOT NULL,
  reference text,
  recorded_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (group_id, round, user_id)
);
CREATE TABLE IF NOT EXISTS ajo_payouts (
  id text PRIMARY KEY,
  group_id text NOT NULL,
  round integer NOT NULL,
  user_id text NOT NULL,
  amount_minor bigint NOT NULL,
  reference text NOT NULL,
  recorded_by text NOT NULL,
  created_at timestamptz NOT NULL,
  UNIQUE (group_id, round)
);
CREATE TABLE IF NOT EXISTS ajo_reminders (
  id text PRIMARY KEY,
  sent_at timestamptz NOT NULL
);
