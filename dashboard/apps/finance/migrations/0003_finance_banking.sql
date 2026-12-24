-- Bank connections: a provider credential sealed with the host's master key
-- (never in .env), and which of the provider's accounts feeds which Finance
-- account. A connection with no credential is switched off.

CREATE TABLE IF NOT EXISTS bank_connection (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    provider text NOT NULL CHECK (provider IN ('simplefin', 'enable_banking', 'paypal')),
    label text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'error', 'reconnect')),
    secret_cipher bytea,
    secret_nonce bytea,
    secret_key_id text NOT NULL DEFAULT '',
    last_sync_at timestamptz,
    last_error text NOT NULL DEFAULT '',
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bank_connection_shelf_idx ON bank_connection (shelf_key, created_at);

CREATE TABLE IF NOT EXISTS bank_link (
    connection_id uuid NOT NULL REFERENCES bank_connection (id) ON DELETE CASCADE,
    remote_id text NOT NULL,
    account_id uuid NOT NULL REFERENCES account (id) ON DELETE CASCADE,
    remote_name text NOT NULL DEFAULT '',
    PRIMARY KEY (connection_id, remote_id)
);
CREATE INDEX IF NOT EXISTS bank_link_account_idx ON bank_link (account_id);
