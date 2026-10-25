-- Bookings. One row per (staff, slot) in booking_slots: the primary key makes double booking impossible.
CREATE TABLE IF NOT EXISTS bookings (
  id text PRIMARY KEY,
  code text NOT NULL UNIQUE,
  service_id text NOT NULL,
  staff_id text NOT NULL,
  user_id text,
  customer_name text NOT NULL,
  customer_phone text NOT NULL,
  customer_email text,
  note text,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL,
  price_minor bigint NOT NULL,
  deposit_minor bigint NOT NULL,
  currency text NOT NULL,
  hold_expires_at timestamptz,
  cancel_reason text,
  needs_refund boolean NOT NULL DEFAULT false,
  reminded_at timestamptz,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS bookings_starts ON bookings (starts_at);
CREATE INDEX IF NOT EXISTS bookings_phone ON bookings (customer_phone);
CREATE TABLE IF NOT EXISTS booking_slots (
  staff_id text NOT NULL,
  slot_at timestamptz NOT NULL,
  booking_id text NOT NULL,
  PRIMARY KEY (staff_id, slot_at)
);
CREATE INDEX IF NOT EXISTS booking_slots_booking ON booking_slots (booking_id);
