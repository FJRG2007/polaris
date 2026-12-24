-- PayPal partner mode: an instance whose administrator holds PayPal partner
-- access sends people through PayPal's consent page instead of asking for
-- their own app. Set up once in Management > Polaris apps > Finance >
-- Settings; its secret sealed with the host's master key. A removed one keeps
-- its row with no secret, and Connect PayPal goes back to asking for an app.
CREATE TABLE IF NOT EXISTS paypal_partner_app (
    id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    client_id text NOT NULL DEFAULT '',
    -- The partner's own PayPal merchant (payer) id, for the seller status calls.
    partner_merchant_id text NOT NULL DEFAULT '',
    environment text NOT NULL DEFAULT 'live' CHECK (environment IN ('live', 'sandbox')),
    -- The partner's BN code, sent as PayPal-Partner-Attribution-Id when set.
    attribution_id text NOT NULL DEFAULT '',
    secret_cipher bytea,
    secret_nonce bytea,
    secret_key_id text NOT NULL DEFAULT '',
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- A consent sent to PayPal, waiting for the person to come back. Single use:
-- the callback takes it; one older than an hour is ignored. The tracking id
-- is ours and secret, so the merchant is looked up by it, never taken from
-- the address PayPal sends back.
CREATE TABLE IF NOT EXISTS paypal_partner_state (
    tracking_id text PRIMARY KEY,
    shelf_key text NOT NULL,
    user_id uuid NOT NULL,
    label text NOT NULL DEFAULT '',
    connection_id uuid REFERENCES bank_connection (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS paypal_partner_state_created_idx ON paypal_partner_state (created_at);

-- The merchant a partner-mode PayPal connection reads; empty for one read
-- with the person's own app, which is every connection made before this.
ALTER TABLE bank_connection ADD COLUMN IF NOT EXISTS merchant_id text NOT NULL DEFAULT '';
