-- Refunds and transfers between the shelf's own accounts, paired after an
-- import: a refunded purchase and its refund leave income and spending, and
-- the two legs of a transfer share one group.

ALTER TABLE movement ADD COLUMN IF NOT EXISTS refund_of uuid REFERENCES movement (id) ON DELETE SET NULL;
ALTER TABLE movement ADD COLUMN IF NOT EXISTS refunded boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS movement_refund_of_key ON movement (refund_of) WHERE refund_of IS NOT NULL;
CREATE INDEX IF NOT EXISTS movement_transfer_group_idx ON movement (shelf_key, transfer_group) WHERE transfer_group IS NOT NULL;
CREATE INDEX IF NOT EXISTS movement_unpaired_idx ON movement (shelf_key, currency, amount_cents, date) WHERE transfer_group IS NULL;
