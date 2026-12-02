-- Venues linked from another app's `venue-ledger/1` feed: which venue books to
-- which cost centre and account, and what each month brought.

CREATE TABLE IF NOT EXISTS venue_link (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    -- The app that provides the feed, and its own id for the venue.
    provider text NOT NULL,
    venue_id text NOT NULL,
    venue_name text NOT NULL,
    currency char(3) NOT NULL,
    cost_center_id uuid REFERENCES cost_center (id) ON DELETE SET NULL,
    account_id uuid REFERENCES account (id) ON DELETE SET NULL,
    linked_by uuid,
    -- The last month read back complete ("YYYY-MM"); later months are read again on every sync.
    synced_through text NOT NULL DEFAULT '',
    last_sync_at timestamptz,
    last_error text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS venue_link_key ON venue_link (shelf_key, provider, venue_id);

CREATE TABLE IF NOT EXISTS venue_month (
    link_id uuid NOT NULL REFERENCES venue_link (id) ON DELETE CASCADE,
    month text NOT NULL,
    complete boolean NOT NULL DEFAULT false,
    gross_cents bigint NOT NULL DEFAULT 0,
    sales_cents bigint NOT NULL DEFAULT 0,
    discounts_cents bigint NOT NULL DEFAULT 0,
    tips_cents bigint NOT NULL DEFAULT 0,
    refunds_cents bigint NOT NULL DEFAULT 0,
    purchases_cents bigint NOT NULL DEFAULT 0,
    orders integer NOT NULL DEFAULT 0,
    covers integer NOT NULL DEFAULT 0,
    -- [{ name, cents }] per sales category and per supplier, as the month was read.
    categories jsonb NOT NULL DEFAULT '[]',
    suppliers jsonb NOT NULL DEFAULT '[]',
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (link_id, month)
);

CREATE TABLE IF NOT EXISTS venue_day (
    link_id uuid NOT NULL REFERENCES venue_link (id) ON DELETE CASCADE,
    day date NOT NULL,
    sales_cents bigint NOT NULL DEFAULT 0,
    orders integer NOT NULL DEFAULT 0,
    covers integer NOT NULL DEFAULT 0,
    PRIMARY KEY (link_id, day)
);

-- What a feed booked, so reading the same month again changes it instead of adding it twice.
ALTER TABLE movement ADD COLUMN IF NOT EXISTS external_key text;
CREATE UNIQUE INDEX IF NOT EXISTS movement_external_key ON movement (shelf_key, external_key) WHERE external_key IS NOT NULL;
ALTER TABLE price_observation ADD COLUMN IF NOT EXISTS external_key text;
CREATE UNIQUE INDEX IF NOT EXISTS price_observation_external_key ON price_observation (shelf_key, external_key) WHERE external_key IS NOT NULL;
