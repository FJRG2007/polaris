-- The Enable Banking application is the instance's, set up once by an
-- administrator in Management > Polaris apps > Finance > Settings, and every
-- shelf connects its banks through it. A removed one keeps its row with no
-- secret, so nothing older is read in its place.
CREATE TABLE IF NOT EXISTS bank_instance_app (
    provider text PRIMARY KEY CHECK (provider IN ('enable_banking')),
    public_id text NOT NULL DEFAULT '',
    secret_cipher bytea,
    secret_nonce bytea,
    secret_key_id text NOT NULL DEFAULT '',
    updated_by uuid,
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- An application a shelf set up before this moved: the first one set up
-- becomes the instance's. The shelf rows stay where they are, unread.
INSERT INTO bank_instance_app (provider, public_id, secret_cipher, secret_nonce, secret_key_id, updated_by, updated_at)
SELECT DISTINCT ON (provider) provider, public_id, secret_cipher, secret_nonce, secret_key_id, updated_by, updated_at
  FROM bank_provider_app
 WHERE provider = 'enable_banking'
 ORDER BY provider, updated_at
ON CONFLICT (provider) DO NOTHING;

-- PayPal lets an app read only the account it belongs to, so its client id
-- and secret are the person's own account: they are a connection's
-- credential, sealed on the connection like a SimpleFIN access.
ALTER TABLE bank_connection ADD COLUMN IF NOT EXISTS environment text NOT NULL DEFAULT 'live' CHECK (environment IN ('live', 'sandbox'));

-- A PayPal connection made before this moved takes its shelf's app. The shelf
-- rows stay where they are, unread.
UPDATE bank_connection
   SET secret_cipher = bank_provider_app.secret_cipher,
       secret_nonce = bank_provider_app.secret_nonce,
       secret_key_id = bank_provider_app.secret_key_id,
       environment = bank_provider_app.environment
  FROM bank_provider_app
 WHERE bank_connection.provider = 'paypal'
   AND bank_provider_app.provider = 'paypal'
   AND bank_provider_app.shelf_key = bank_connection.shelf_key
   AND bank_connection.secret_cipher IS NULL;
