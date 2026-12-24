-- Online store tables. Amounts are integer minor units.
CREATE TABLE IF NOT EXISTS products (
  id text PRIMARY KEY,
  name text NOT NULL,
  category text NOT NULL,
  price_minor bigint NOT NULL,
  stock integer NOT NULL,
  unit text,
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
  id text PRIMARY KEY,
  code text NOT NULL UNIQUE,
  user_id text,
  customer_name text NOT NULL,
  customer_phone text NOT NULL,
  customer_email text,
  address text,
  zone text NOT NULL,
  payment_method text NOT NULL,
  status text NOT NULL,
  subtotal_minor bigint NOT NULL,
  delivery_minor bigint NOT NULL,
  total_minor bigint NOT NULL,
  currency text NOT NULL,
  note text,
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  paid_at timestamptz
);
CREATE INDEX IF NOT EXISTS orders_status_created ON orders (status, created_at);
CREATE INDEX IF NOT EXISTS orders_phone ON orders (customer_phone);
CREATE TABLE IF NOT EXISTS order_items (
  id text PRIMARY KEY,
  order_id text NOT NULL,
  product_id text NOT NULL,
  name text NOT NULL,
  unit_minor bigint NOT NULL,
  quantity integer NOT NULL
);
CREATE INDEX IF NOT EXISTS order_items_order ON order_items (order_id);
