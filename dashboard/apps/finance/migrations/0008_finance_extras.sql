-- Subscription charges linked to their billing period, exceptions to a
-- recurring movement's schedule, budgets over a group of categories, a
-- wishlist with the prices seen, risk capital, the change history and the
-- calendar feed's secret.

-- Which movement paid which period of a subscription. One charge per period,
-- and a movement pays at most one period of one subscription.
CREATE TABLE IF NOT EXISTS subscription_charge (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    subscription_id uuid NOT NULL REFERENCES subscription (id) ON DELETE CASCADE,
    movement_id uuid NOT NULL REFERENCES movement (id) ON DELETE CASCADE,
    period_start date NOT NULL,
    -- 'auto' was matched after an import or a sync; 'manual' was linked by a person.
    source text NOT NULL DEFAULT 'auto' CHECK (source IN ('auto', 'manual')),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS subscription_charge_period_key ON subscription_charge (subscription_id, period_start);
CREATE UNIQUE INDEX IF NOT EXISTS subscription_charge_movement_key ON subscription_charge (movement_id);

-- One occurrence of a confirmed recurring movement that does not follow the
-- schedule: skipped, moved to another day, or for another amount.
CREATE TABLE IF NOT EXISTS recurring_exception (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    pattern_id uuid NOT NULL REFERENCES recurring_pattern (id) ON DELETE CASCADE,
    occurrence date NOT NULL,
    action text NOT NULL CHECK (action IN ('skip', 'move', 'amount')),
    moved_to date,
    amount_cents bigint CHECK (amount_cents >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (action <> 'move' OR moved_to IS NOT NULL),
    CHECK (action <> 'amount' OR amount_cents IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS recurring_exception_key ON recurring_exception (pattern_id, occurrence);

-- A monthly limit over several categories at once ("Going out": bars,
-- restaurants, taxis). A category may sit in more than one.
CREATE TABLE IF NOT EXISTS group_budget (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    name text NOT NULL,
    limit_cents bigint NOT NULL CHECK (limit_cents > 0),
    currency char(3) NOT NULL DEFAULT 'EUR',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS group_budget_shelf_idx ON group_budget (shelf_key);

CREATE TABLE IF NOT EXISTS group_budget_category (
    group_budget_id uuid NOT NULL REFERENCES group_budget (id) ON DELETE CASCADE,
    category_id uuid NOT NULL REFERENCES category (id) ON DELETE CASCADE,
    PRIMARY KEY (group_budget_id, category_id)
);

CREATE TABLE IF NOT EXISTS wish (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    name text NOT NULL,
    url text NOT NULL DEFAULT '',
    -- The price it is worth buying at; null when any price will do.
    target_cents bigint CHECK (target_cents > 0),
    currency char(3) NOT NULL DEFAULT 'EUR',
    priority smallint NOT NULL DEFAULT 2 CHECK (priority BETWEEN 1 AND 3),
    note text NOT NULL DEFAULT '',
    bought_on date,
    bought_cents bigint CHECK (bought_cents >= 0),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wish_shelf_idx ON wish (shelf_key, bought_on);

CREATE TABLE IF NOT EXISTS wish_price (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    wish_id uuid NOT NULL REFERENCES wish (id) ON DELETE CASCADE,
    cents bigint NOT NULL CHECK (cents > 0),
    seen_on date NOT NULL,
    store text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wish_price_wish_idx ON wish_price (wish_id, seen_on);

-- Money put at risk (a startup, crypto, a friend's business): what went in,
-- what came back and what it is worth now.
CREATE TABLE IF NOT EXISTS risk_venture (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    name text NOT NULL,
    currency char(3) NOT NULL DEFAULT 'EUR',
    note text NOT NULL DEFAULT '',
    closed boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS risk_venture_shelf_idx ON risk_venture (shelf_key, closed);

CREATE TABLE IF NOT EXISTS risk_entry (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    venture_id uuid NOT NULL REFERENCES risk_venture (id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('invest', 'return', 'value')),
    amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
    date date NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS risk_entry_venture_idx ON risk_entry (venture_id, date);

-- Who changed what in the books, newest first. The summary is the record's
-- name at the time, so the line still reads after the record is gone.
CREATE TABLE IF NOT EXISTS change_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    at timestamptz NOT NULL DEFAULT now(),
    actor_id uuid,
    entity text NOT NULL,
    entity_id uuid,
    action text NOT NULL CHECK (action IN ('create', 'update', 'delete')),
    summary text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS change_log_shelf_idx ON change_log (shelf_key, at DESC);

-- The secret address of a shelf's calendar feed. Only its SHA-256 is kept;
-- the feed reads as whoever made it, so it stops when their access does.
CREATE TABLE IF NOT EXISTS calendar_feed (
    shelf_key text PRIMARY KEY,
    token_hash text NOT NULL UNIQUE,
    created_by uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
