-- Invoices: issued and received, filed in folders, owed to the shelf or by
-- it, settled by one movement on their own or several together in a batch,
-- with a timeline of steps while a reimbursement is chased. The document
-- itself is kept through Polaris's storage placement; a row records only
-- where (`file_key` is `<storage target>:<uuid>`, never a path).
-- Additive only: new tables, nothing existing changes.

CREATE TABLE IF NOT EXISTS invoice_folder (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    parent_id uuid REFERENCES invoice_folder (id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invoice_folder_shelf_idx ON invoice_folder (shelf_key);
CREATE INDEX IF NOT EXISTS invoice_folder_parent_idx ON invoice_folder (parent_id);

-- Several invoices owed by or to the same party, paid by one movement.
CREATE TABLE IF NOT EXISTS invoice_batch (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    direction text NOT NULL CHECK (direction IN ('receivable', 'payable')),
    reference text NOT NULL DEFAULT '',
    note text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'canceled')),
    contact_id uuid REFERENCES contact (id) ON DELETE SET NULL,
    settled_movement_id uuid REFERENCES movement (id) ON DELETE SET NULL,
    settled_on date,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invoice_batch_shelf_idx ON invoice_batch (shelf_key, status);
CREATE UNIQUE INDEX IF NOT EXISTS invoice_batch_reference_key ON invoice_batch (shelf_key, reference) WHERE reference <> '';

CREATE TABLE IF NOT EXISTS invoice (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    -- 'issued': written here, numbered and printable; 'received': a document someone sent.
    source text NOT NULL DEFAULT 'issued' CHECK (source IN ('issued', 'received')),
    number text NOT NULL DEFAULT '',
    alias text NOT NULL DEFAULT '',
    sender_name text NOT NULL DEFAULT '',
    sender_tax_id text NOT NULL DEFAULT '',
    recipient_name text NOT NULL DEFAULT '',
    recipient_tax_id text NOT NULL DEFAULT '',
    amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
    paid_cents bigint NOT NULL DEFAULT 0 CHECK (paid_cents >= 0),
    currency char(3) NOT NULL DEFAULT 'EUR',
    -- Who owes whom; null keeps the invoice as a document only.
    direction text CHECK (direction IN ('receivable', 'payable')),
    contact_id uuid REFERENCES contact (id) ON DELETE SET NULL,
    -- The code asked for in the transfer's concept, so its movement is matched exactly.
    payment_ref text NOT NULL DEFAULT '',
    issued_on date NOT NULL DEFAULT CURRENT_DATE,
    due_on date,
    paid_on date,
    settled_movement_id uuid REFERENCES movement (id) ON DELETE SET NULL,
    batch_id uuid REFERENCES invoice_batch (id) ON DELETE SET NULL,
    folder_id uuid REFERENCES invoice_folder (id) ON DELETE SET NULL,
    pending_id uuid REFERENCES pending_payment (id) ON DELETE SET NULL,
    -- VAT on the issued lines, in basis points (21 % is 2100).
    tax_bps integer CHECK (tax_bps BETWEEN 0 AND 10000),
    items jsonb NOT NULL DEFAULT '[]'::jsonb,
    notes text NOT NULL DEFAULT '',
    file_key text NOT NULL DEFAULT '',
    file_name text NOT NULL DEFAULT '',
    file_size integer,
    file_mime text NOT NULL DEFAULT '',
    created_by uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invoice_shelf_idx ON invoice (shelf_key, issued_on DESC);
CREATE INDEX IF NOT EXISTS invoice_open_idx ON invoice (shelf_key, direction) WHERE direction IS NOT NULL AND paid_on IS NULL;
CREATE INDEX IF NOT EXISTS invoice_folder_idx ON invoice (folder_id);
CREATE INDEX IF NOT EXISTS invoice_batch_idx ON invoice (batch_id);
CREATE INDEX IF NOT EXISTS invoice_movement_idx ON invoice (settled_movement_id);
CREATE UNIQUE INDEX IF NOT EXISTS invoice_payment_ref_key ON invoice (shelf_key, payment_ref) WHERE payment_ref <> '';

-- The timeline of a reimbursement or a claim: what happened, what is next.
CREATE TABLE IF NOT EXISTS invoice_step (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    invoice_id uuid NOT NULL REFERENCES invoice (id) ON DELETE CASCADE,
    label text NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'done')),
    position integer NOT NULL DEFAULT 0,
    happened_on date,
    note text NOT NULL DEFAULT '',
    movement_id uuid REFERENCES movement (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS invoice_step_invoice_idx ON invoice_step (invoice_id, position);
