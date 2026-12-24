-- What the bank says a balance was, flagged and split movements, notes linked
-- to a movement, money still to pay or collect (alone or in a group),
-- installment providers with their plans, and how a recurring movement's
-- schedule treats weekends and money that only passes through.

-- A balance the bank reported on a day: the last line of an imported
-- statement, a bank connection's sync, or typed by a person. The books'
-- own balance is never stored; it is compared against these.
CREATE TABLE IF NOT EXISTS balance_snapshot (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id uuid NOT NULL REFERENCES account (id) ON DELETE CASCADE,
    day date NOT NULL,
    balance_cents bigint NOT NULL,
    source text NOT NULL CHECK (source IN ('statement', 'bank', 'manual')),
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS balance_snapshot_key ON balance_snapshot (account_id, day, source);

-- A movement somebody wants to look at again, with why.
ALTER TABLE movement ADD COLUMN IF NOT EXISTS flagged boolean NOT NULL DEFAULT false;
ALTER TABLE movement ADD COLUMN IF NOT EXISTS flag_note text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS movement_flagged_idx ON movement (shelf_key, date DESC) WHERE flagged;

-- A split movement is the original with its amount lowered plus one movement
-- per other part, each pointing back at it, so every total already counts
-- the parts under their own categories.
ALTER TABLE movement ADD COLUMN IF NOT EXISTS split_of uuid REFERENCES movement (id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS movement_split_idx ON movement (split_of) WHERE split_of IS NOT NULL;

-- A Polaris note about a movement. The note lives in Notes; only its id is kept.
CREATE TABLE IF NOT EXISTS movement_note (
    movement_id uuid NOT NULL REFERENCES movement (id) ON DELETE CASCADE,
    note_id text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (movement_id, note_id)
);

-- Several payments that belong together: a trip, a works budget, a shared bill.
CREATE TABLE IF NOT EXISTS payment_group (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    name text NOT NULL,
    currency char(3) NOT NULL DEFAULT 'EUR',
    note text NOT NULL DEFAULT '',
    closed boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payment_group_shelf_idx ON payment_group (shelf_key, closed);

-- Money still to pay ('out') or to collect ('in'), due on a day, settled by
-- one or more movements.
CREATE TABLE IF NOT EXISTS pending_payment (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    direction text NOT NULL CHECK (direction IN ('in', 'out')),
    concept text NOT NULL,
    amount_cents bigint NOT NULL CHECK (amount_cents > 0),
    currency char(3) NOT NULL DEFAULT 'EUR',
    due_on date,
    contact_id uuid REFERENCES contact (id) ON DELETE SET NULL,
    group_id uuid REFERENCES payment_group (id) ON DELETE SET NULL,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'canceled')),
    note text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    settled_at timestamptz
);
CREATE INDEX IF NOT EXISTS pending_payment_shelf_idx ON pending_payment (shelf_key, status, due_on);
CREATE INDEX IF NOT EXISTS pending_payment_group_idx ON pending_payment (group_id) WHERE group_id IS NOT NULL;

-- One part paid towards a pending payment, from a movement or by hand.
CREATE TABLE IF NOT EXISTS pending_payment_step (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pending_id uuid NOT NULL REFERENCES pending_payment (id) ON DELETE CASCADE,
    amount_cents bigint NOT NULL CHECK (amount_cents > 0),
    paid_on date NOT NULL,
    movement_id uuid REFERENCES movement (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pending_payment_step_idx ON pending_payment_step (pending_id);
CREATE UNIQUE INDEX IF NOT EXISTS pending_payment_step_movement_key ON pending_payment_step (movement_id) WHERE movement_id IS NOT NULL;

-- A buy-now-pay-later or card installment provider, with the credit it
-- grants the shelf.
CREATE TABLE IF NOT EXISTS installment_provider (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    name text NOT NULL,
    limit_cents bigint CHECK (limit_cents > 0),
    currency char(3) NOT NULL DEFAULT 'EUR',
    -- The most installments it offers, and the smallest purchase it splits.
    max_installments smallint CHECK (max_installments BETWEEN 2 AND 120),
    min_purchase_cents bigint CHECK (min_purchase_cents > 0),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS installment_provider_name_key ON installment_provider (shelf_key, lower(name));

-- One purchase paid in installments through a provider.
CREATE TABLE IF NOT EXISTS installment_plan (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    provider_id uuid NOT NULL REFERENCES installment_provider (id) ON DELETE CASCADE,
    concept text NOT NULL,
    total_cents bigint NOT NULL CHECK (total_cents > 0),
    -- Fees on top of the price, spread over the installments.
    fee_cents bigint NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
    installments smallint NOT NULL CHECK (installments BETWEEN 1 AND 120),
    paid_count smallint NOT NULL DEFAULT 0 CHECK (paid_count >= 0),
    cycle text NOT NULL DEFAULT 'monthly' CHECK (cycle IN ('weekly', 'biweekly', 'monthly')),
    first_due date NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (paid_count <= installments)
);
CREATE INDEX IF NOT EXISTS installment_plan_provider_idx ON installment_plan (provider_id);

-- A recurring movement due on a weekend moves to the business day after or
-- before; money that only passes through the account stays out of the forecast.
ALTER TABLE recurring_pattern ADD COLUMN IF NOT EXISTS business_day text NOT NULL DEFAULT 'none' CHECK (business_day IN ('none', 'next', 'previous'));
ALTER TABLE recurring_pattern ADD COLUMN IF NOT EXISTS pass_through boolean NOT NULL DEFAULT false;
