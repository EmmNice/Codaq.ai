-- Point of sale. Amounts in minor units. Every stock change is a row in stock_movements.
CREATE TABLE IF NOT EXISTS products (
  id text PRIMARY KEY,
  sku text NOT NULL UNIQUE,
  name text NOT NULL,
  price_minor bigint NOT NULL,
  cost_minor bigint NOT NULL,
  stock integer NOT NULL,
  reorder_level integer NOT NULL,
  active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL
);
-- The id comes from the till (a UUID made when the sale happened), so a sale synced twice is stored once.
CREATE TABLE IF NOT EXISTS sales (
  id text PRIMARY KEY,
  number text NOT NULL UNIQUE,
  cashier_id text NOT NULL,
  payment_method text NOT NULL,
  total_minor bigint NOT NULL,
  cost_minor bigint NOT NULL,
  cash_received_minor bigint,
  change_minor bigint NOT NULL,
  customer_phone text,
  offline boolean NOT NULL,
  short_stock boolean NOT NULL DEFAULT false,
  sold_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sales_sold_at ON sales (sold_at);
CREATE TABLE IF NOT EXISTS sale_items (
  id text PRIMARY KEY,
  sale_id text NOT NULL,
  product_id text NOT NULL,
  name text NOT NULL,
  unit_minor bigint NOT NULL,
  cost_minor bigint NOT NULL,
  quantity integer NOT NULL
);
CREATE INDEX IF NOT EXISTS sale_items_sale ON sale_items (sale_id);
CREATE TABLE IF NOT EXISTS stock_movements (
  id text PRIMARY KEY,
  product_id text NOT NULL,
  delta integer NOT NULL,
  reason text NOT NULL,
  ref text,
  created_by text,
  created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS stock_movements_product ON stock_movements (product_id, created_at);
