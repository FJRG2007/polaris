-- Subscriptions with their arrangement history (what each period really
-- cost), and recurring movements found in the books.

CREATE TABLE IF NOT EXISTS subscription (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    name text NOT NULL,
    price_cents bigint NOT NULL CHECK (price_cents >= 0),
    currency char(3) NOT NULL DEFAULT 'EUR',
    cycle text NOT NULL CHECK (cycle IN ('daily', 'weekly', 'biweekly', 'monthly', 'bimonthly', 'quarterly', 'semiannual', 'yearly')),
    next_billing date NOT NULL,
    start_date date NOT NULL,
    end_date date,
    state text NOT NULL DEFAULT 'normal' CHECK (state IN ('normal', 'free_trial', 'reduced_price', 'shared', 'paused', 'cancelled')),
    account_id uuid REFERENCES account (id) ON DELETE SET NULL,
    category_id uuid REFERENCES category (id) ON DELETE SET NULL,
    contact_id uuid REFERENCES contact (id) ON DELETE SET NULL,
    cost_center_id uuid REFERENCES cost_center (id) ON DELETE SET NULL,
    concept_key text NOT NULL DEFAULT '',
    note text NOT NULL DEFAULT '',
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS subscription_shelf_idx ON subscription (shelf_key, next_billing);

CREATE TABLE IF NOT EXISTS subscription_arrangement (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    subscription_id uuid NOT NULL REFERENCES subscription (id) ON DELETE CASCADE,
    from_date date NOT NULL,
    to_date date,
    state text NOT NULL CHECK (state IN ('normal', 'free_trial', 'reduced_price', 'shared', 'paused', 'cancelled')),
    actual_price_cents bigint CHECK (actual_price_cents >= 0),
    shared_percent integer CHECK (shared_percent BETWEEN 0 AND 100),
    shared_contact_id uuid REFERENCES contact (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS subscription_arrangement_sub_idx ON subscription_arrangement (subscription_id, from_date);

CREATE TABLE IF NOT EXISTS recurring_pattern (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    concept_key text NOT NULL,
    concept text NOT NULL,
    type text NOT NULL CHECK (type IN ('income', 'expense')),
    currency char(3) NOT NULL,
    cycle text NOT NULL,
    average_cents bigint NOT NULL,
    occurrences integer NOT NULL DEFAULT 0,
    last_date date NOT NULL,
    next_expected date NOT NULL,
    confidence real NOT NULL DEFAULT 0,
    day_start smallint,
    day_end smallint,
    status text NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested', 'confirmed', 'dismissed')),
    subscription_id uuid REFERENCES subscription (id) ON DELETE SET NULL,
    end_date date,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS recurring_pattern_key ON recurring_pattern (shelf_key, type, currency, concept_key);
