-- Codaq module: payments 2.0 (Bachs). The provider's checkout id, used to read the result back.
ALTER TABLE payments ADD COLUMN IF NOT EXISTS provider_checkout_id text;
CREATE INDEX IF NOT EXISTS payments_checkout ON payments (provider_checkout_id);
