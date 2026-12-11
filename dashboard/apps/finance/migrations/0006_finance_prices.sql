-- Supplier unit prices: the articles each supplier (a contact) sells, every
-- price seen for them per kg, l or unit, and the rise a shelf alerts on.

ALTER TABLE settings ADD COLUMN IF NOT EXISTS price_alert_bps integer NOT NULL DEFAULT 500 CHECK (price_alert_bps BETWEEN 1 AND 100000);

CREATE TABLE IF NOT EXISTS supplier_article (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    contact_id uuid NOT NULL REFERENCES contact (id) ON DELETE CASCADE,
    name text NOT NULL,
    -- The name with no sizes, accents or punctuation (model/unit-price.ts articleKey).
    article_key text NOT NULL,
    -- The supplier's own code for it, when its documents print one.
    code text NOT NULL DEFAULT '',
    base_unit text NOT NULL CHECK (base_unit IN ('kg', 'l', 'unit')),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS supplier_article_key ON supplier_article (contact_id, article_key, base_unit);
CREATE INDEX IF NOT EXISTS supplier_article_code_idx ON supplier_article (contact_id, upper(code)) WHERE code <> '';

CREATE TABLE IF NOT EXISTS price_observation (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    -- The supplier and article it was matched to; on a review, the candidate a person confirms.
    contact_id uuid REFERENCES contact (id) ON DELETE CASCADE,
    article_id uuid REFERENCES supplier_article (id) ON DELETE SET NULL,
    -- What the document said, kept as written.
    supplier_name text NOT NULL DEFAULT '',
    supplier_tax_id text NOT NULL DEFAULT '',
    description text NOT NULL,
    code text NOT NULL DEFAULT '',
    observed_on date NOT NULL,
    currency char(3) NOT NULL,
    -- How much was bought, in thousandths of the line's own unit, and that unit and pack as written.
    quantity_milli bigint NOT NULL CHECK (quantity_milli > 0),
    unit text NOT NULL DEFAULT '',
    pack_size text NOT NULL DEFAULT '',
    -- The goods before and after their discount; VAT, deposit and shipping beside them, never in them.
    line_cents bigint NOT NULL CHECK (line_cents >= 0),
    discount_cents bigint NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
    vat_bps integer NOT NULL DEFAULT 0 CHECK (vat_bps BETWEEN 0 AND 10000),
    includes_vat boolean NOT NULL DEFAULT false,
    deposit_cents bigint NOT NULL DEFAULT 0 CHECK (deposit_cents >= 0),
    shipping_cents bigint NOT NULL DEFAULT 0 CHECK (shipping_cents >= 0),
    net_cents bigint NOT NULL CHECK (net_cents >= 0),
    -- The base unit it was measured in and the net price per base unit, in thousandths of a cent.
    base_unit text NOT NULL CHECK (base_unit IN ('kg', 'l', 'unit')),
    base_amount_milli bigint NOT NULL CHECK (base_amount_milli > 0),
    base_price_milli bigint NOT NULL CHECK (base_price_milli >= 0),
    -- The price it was compared with and the change, in basis points of that one.
    previous_id uuid REFERENCES price_observation (id) ON DELETE SET NULL,
    change_bps integer,
    status text NOT NULL CHECK (status IN ('first', 'ok', 'alert', 'review', 'dismissed')),
    review_reason text CHECK (review_reason IN ('supplier', 'article', 'unit', 'measure')),
    source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'document', 'automation', 'feed')),
    created_by text,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS price_observation_shelf_idx ON price_observation (shelf_key, observed_on DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS price_observation_attention_idx ON price_observation (shelf_key, status) WHERE status IN ('alert', 'review');
CREATE INDEX IF NOT EXISTS price_observation_article_idx ON price_observation (article_id, observed_on DESC, created_at DESC);
