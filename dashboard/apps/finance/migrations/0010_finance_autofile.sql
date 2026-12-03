-- Rules that file movements by who, by a word in the description or by the
-- amount, typed by a person or learned from a category picked by hand; a
-- transfer somebody took apart that is never paired again on its own; and
-- the provider applications (Enable Banking, PayPal) a shelf connects banks
-- through, with the sign-ins still waiting for the bank to answer.

-- Every rule, typed or learned. The older `category_rule` (who and concept,
-- typed only) is no longer written: a shelf's rows there are moved in here
-- the first time its rules are read (`src/lib/categories.ts` `adoptLegacyRules`).
CREATE TABLE IF NOT EXISTS categorization_rule (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    -- merchant: who the line names, folded; concept: the concept's identity
    -- key; description: a word or phrase the concept contains; amount: only
    -- the amount range (and direction) decides.
    match_type text NOT NULL CHECK (match_type IN ('merchant', 'concept', 'description', 'amount')),
    match_value text NOT NULL DEFAULT '',
    -- An optional range on the amount, in cents, both ends included.
    min_cents bigint CHECK (min_cents IS NULL OR min_cents >= 0),
    max_cents bigint CHECK (max_cents IS NULL OR max_cents >= 0),
    direction text NOT NULL DEFAULT 'any' CHECK (direction IN ('any', 'in', 'out')),
    category_id uuid NOT NULL REFERENCES category (id) ON DELETE CASCADE,
    -- typed: a person wrote it; learned: kept from a category picked by hand.
    origin text NOT NULL DEFAULT 'typed' CHECK (origin IN ('typed', 'learned')),
    -- How many movements it has filed.
    hits integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (match_type <> 'amount' OR min_cents IS NOT NULL OR max_cents IS NOT NULL),
    CHECK (min_cents IS NULL OR max_cents IS NULL OR min_cents <= max_cents)
);
CREATE UNIQUE INDEX IF NOT EXISTS categorization_rule_match_key
    ON categorization_rule (shelf_key, match_type, match_value, direction, (COALESCE(min_cents, -1)), (COALESCE(max_cents, -1)));
CREATE INDEX IF NOT EXISTS categorization_rule_category_idx ON categorization_rule (category_id);

-- A transfer somebody unpaired by hand: the pairing after an import leaves it alone.
ALTER TABLE movement ADD COLUMN IF NOT EXISTS pair_dismissed boolean NOT NULL DEFAULT false;

-- A provider application a shelf reaches banks through, its credential sealed
-- with the host's master key: Enable Banking (application id and private key)
-- or PayPal (client id and secret). Never in .env.
CREATE TABLE IF NOT EXISTS bank_provider_app (
    shelf_key text NOT NULL,
    provider text NOT NULL CHECK (provider IN ('enable_banking', 'paypal')),
    -- What is safe to show: the application or client id, the PayPal environment.
    public_id text NOT NULL DEFAULT '',
    environment text NOT NULL DEFAULT 'live' CHECK (environment IN ('live', 'sandbox')),
    secret_cipher bytea NOT NULL,
    secret_nonce bytea NOT NULL,
    secret_key_id text NOT NULL DEFAULT '',
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (shelf_key, provider)
);

-- A bank sign-in sent to Enable Banking, waiting for the person to come back.
-- Single use: the callback takes it; one older than an hour is ignored.
CREATE TABLE IF NOT EXISTS bank_auth_state (
    state text PRIMARY KEY,
    shelf_key text NOT NULL,
    user_id uuid NOT NULL,
    provider text NOT NULL CHECK (provider IN ('enable_banking')),
    bank_name text NOT NULL,
    country char(2) NOT NULL,
    label text NOT NULL DEFAULT '',
    -- Set when it renews a connection that needs connecting again.
    connection_id uuid REFERENCES bank_connection (id) ON DELETE CASCADE,
    valid_until timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bank_auth_state_created_idx ON bank_auth_state (created_at);

-- When the bank's consent ends, so the screen can say it before a sync fails.
ALTER TABLE bank_connection ADD COLUMN IF NOT EXISTS valid_until timestamptz;
