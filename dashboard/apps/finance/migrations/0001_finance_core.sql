-- Finance: the shelf's mode, its cost centres, accounts, categories, contacts,
-- category rules, movements and statement imports.
--
-- Applied by the host into this app's own schema (app_finance), with the
-- search path pinned to it, so every name here is unqualified. A shelf is
-- "user:<uuid>" (personal) or "org:<uuid>" (an organization's business); every
-- row carries it and every read filters on it. Money is integer cents with an
-- ISO 4217 currency beside it, never a float.

CREATE TABLE IF NOT EXISTS settings (
    shelf_key text PRIMARY KEY,
    mode text NOT NULL DEFAULT 'personal' CHECK (mode IN ('personal', 'business')),
    currency char(3) NOT NULL DEFAULT 'EUR',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cost_center (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    name text NOT NULL,
    code text NOT NULL DEFAULT '',
    archived boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS cost_center_shelf_name_key ON cost_center (shelf_key, lower(name));

CREATE TABLE IF NOT EXISTS account (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    name text NOT NULL,
    kind text NOT NULL DEFAULT 'checking' CHECK (kind IN ('checking', 'savings', 'card', 'cash', 'investment', 'loan', 'other')),
    bank_name text NOT NULL DEFAULT '',
    iban text NOT NULL DEFAULT '',
    card_last4 text NOT NULL DEFAULT '',
    currency char(3) NOT NULL DEFAULT 'EUR',
    opening_balance_cents bigint NOT NULL DEFAULT 0,
    is_primary boolean NOT NULL DEFAULT false,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disconnected', 'error', 'pending')),
    provider text NOT NULL DEFAULT '',
    external_id text NOT NULL DEFAULT '',
    archived boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_shelf_idx ON account (shelf_key, archived, name);

CREATE TABLE IF NOT EXISTS category (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    name text NOT NULL,
    kind text NOT NULL DEFAULT 'expense' CHECK (kind IN ('expense', 'income', 'both')),
    color text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS category_shelf_name_key ON category (shelf_key, lower(name));

CREATE TABLE IF NOT EXISTS contact (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    name text NOT NULL,
    -- A tax id (NIF/CIF/VAT), uppercased with no separators: the first key a supplier is known by.
    tax_id text NOT NULL DEFAULT '',
    email text NOT NULL DEFAULT '',
    phone text NOT NULL DEFAULT '',
    notes text NOT NULL DEFAULT '',
    -- Every raw string a statement has named this contact by; the name is the person's own choice.
    aliases text[] NOT NULL DEFAULT '{}',
    auto_created boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS contact_shelf_name_key ON contact (shelf_key, lower(name));
CREATE INDEX IF NOT EXISTS contact_shelf_tax_idx ON contact (shelf_key, tax_id) WHERE tax_id <> '';

CREATE TABLE IF NOT EXISTS contact_payment_method (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    contact_id uuid NOT NULL REFERENCES contact (id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('iban', 'us_ach', 'clabe', 'uk_account', 'bizum', 'zelle', 'venmo', 'cash_app', 'paypal', 'other')),
    value text NOT NULL,
    bank_code text NOT NULL DEFAULT '',
    identity_code text NOT NULL DEFAULT '',
    label text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS contact_payment_method_identity_key ON contact_payment_method (shelf_key, kind, identity_code, value);
CREATE INDEX IF NOT EXISTS contact_payment_method_contact_idx ON contact_payment_method (contact_id);

CREATE TABLE IF NOT EXISTS category_rule (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    match_type text NOT NULL CHECK (match_type IN ('merchant', 'concept')),
    match_value text NOT NULL,
    category_id uuid NOT NULL REFERENCES category (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS category_rule_match_key ON category_rule (shelf_key, match_type, match_value);

CREATE TABLE IF NOT EXISTS import_batch (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    account_id uuid REFERENCES account (id) ON DELETE SET NULL,
    format text NOT NULL,
    file_name text NOT NULL DEFAULT '',
    added integer NOT NULL DEFAULT 0,
    skipped integer NOT NULL DEFAULT 0,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS import_batch_shelf_idx ON import_batch (shelf_key, created_at DESC);

CREATE TABLE IF NOT EXISTS movement (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    account_id uuid REFERENCES account (id) ON DELETE SET NULL,
    cost_center_id uuid REFERENCES cost_center (id) ON DELETE SET NULL,
    type text NOT NULL CHECK (type IN ('income', 'expense', 'transfer')),
    -- Which side of a transfer between the shelf's own accounts; null otherwise.
    transfer_direction text CHECK (transfer_direction IN ('out', 'in')),
    transfer_group uuid,
    -- Always positive: the type says which way it went.
    amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
    currency char(3) NOT NULL DEFAULT 'EUR',
    date date NOT NULL,
    concept text NOT NULL DEFAULT '',
    notes text NOT NULL DEFAULT '',
    method text NOT NULL DEFAULT '' CHECK (method IN ('', 'card', 'bank_transfer', 'bizum', 'paypal', 'cash', 'direct_debit', 'other')),
    counterparty text NOT NULL DEFAULT '',
    reference text NOT NULL DEFAULT '',
    dedupe_hash text,
    category_id uuid REFERENCES category (id) ON DELETE SET NULL,
    category_source text NOT NULL DEFAULT 'auto' CHECK (category_source IN ('auto', 'manual')),
    contact_id uuid REFERENCES contact (id) ON DELETE SET NULL,
    source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'import', 'bank', 'feed')),
    import_id uuid REFERENCES import_batch (id) ON DELETE SET NULL,
    excluded_from_balance boolean NOT NULL DEFAULT false,
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS movement_shelf_date_idx ON movement (shelf_key, date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS movement_account_idx ON movement (account_id, date DESC);
CREATE INDEX IF NOT EXISTS movement_category_idx ON movement (shelf_key, category_id);
CREATE INDEX IF NOT EXISTS movement_contact_idx ON movement (shelf_key, contact_id);
CREATE UNIQUE INDEX IF NOT EXISTS movement_dedupe_key ON movement (shelf_key, account_id, dedupe_hash) WHERE dedupe_hash IS NOT NULL;
