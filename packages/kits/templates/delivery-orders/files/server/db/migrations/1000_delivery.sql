-- Food ordering and delivery. Amounts in minor units.
CREATE TABLE IF NOT EXISTS menu_availability (item_id text PRIMARY KEY, available boolean NOT NULL, updated_at timestamptz NOT NULL);
CREATE TABLE IF NOT EXISTS orders (
  id text PRIMARY KEY,
  code text NOT NULL UNIQUE,
  customer_name text NOT NULL,
  customer_phone text NOT NULL,
  address text,
  landmark text,
  zone text NOT NULL,
  note text,
  payment_method text NOT NULL,
  status text NOT NULL,
  subtotal_minor bigint NOT NULL,
  delivery_minor bigint NOT NULL,
  total_minor bigint NOT NULL,
  currency text NOT NULL,
  delivery_code_hash text NOT NULL,
  rider_id text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS orders_status ON orders (status, created_at);
CREATE INDEX IF NOT EXISTS orders_rider ON orders (rider_id, status);
CREATE TABLE IF NOT EXISTS order_items (id text PRIMARY KEY, order_id text NOT NULL, item_id text NOT NULL, name text NOT NULL, unit_minor bigint NOT NULL, quantity integer NOT NULL);
CREATE INDEX IF NOT EXISTS order_items_order ON order_items (order_id);
CREATE TABLE IF NOT EXISTS order_events (id text PRIMARY KEY, order_id text NOT NULL, status text NOT NULL, actor text, created_at timestamptz NOT NULL);
CREATE INDEX IF NOT EXISTS order_events_order ON order_events (order_id, created_at);
