-- Budgets per category, debts and loans with their payments, and savings
-- goals with their contributions.

CREATE TABLE IF NOT EXISTS budget (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    category_id uuid NOT NULL REFERENCES category (id) ON DELETE CASCADE,
    cost_center_id uuid REFERENCES cost_center (id) ON DELETE SET NULL,
    limit_cents bigint NOT NULL CHECK (limit_cents > 0),
    currency char(3) NOT NULL DEFAULT 'EUR',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS budget_category_key ON budget (shelf_key, category_id, currency);

CREATE TABLE IF NOT EXISTS debt (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    name text NOT NULL,
    -- 'owe': money the shelf owes (a loan, a card, a friend); 'owed': money owed to it.
    direction text NOT NULL CHECK (direction IN ('owe', 'owed')),
    kind text NOT NULL DEFAULT 'loan' CHECK (kind IN ('loan', 'mortgage', 'card', 'installments', 'personal', 'other')),
    principal_cents bigint NOT NULL CHECK (principal_cents > 0),
    currency char(3) NOT NULL DEFAULT 'EUR',
    annual_rate_bps integer NOT NULL DEFAULT 0 CHECK (annual_rate_bps BETWEEN 0 AND 100000),
    monthly_payment_cents bigint NOT NULL DEFAULT 0 CHECK (monthly_payment_cents >= 0),
    payment_day smallint CHECK (payment_day BETWEEN 1 AND 31),
    start_date date NOT NULL,
    contact_id uuid REFERENCES contact (id) ON DELETE SET NULL,
    closed boolean NOT NULL DEFAULT false,
    note text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS debt_shelf_idx ON debt (shelf_key, closed);

CREATE TABLE IF NOT EXISTS debt_payment (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    debt_id uuid NOT NULL REFERENCES debt (id) ON DELETE CASCADE,
    amount_cents bigint NOT NULL CHECK (amount_cents > 0),
    date date NOT NULL,
    movement_id uuid REFERENCES movement (id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS debt_payment_debt_idx ON debt_payment (debt_id, date);

CREATE TABLE IF NOT EXISTS savings_goal (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    shelf_key text NOT NULL,
    name text NOT NULL,
    target_cents bigint NOT NULL CHECK (target_cents > 0),
    currency char(3) NOT NULL DEFAULT 'EUR',
    deadline date,
    account_id uuid REFERENCES account (id) ON DELETE SET NULL,
    -- Money set aside for it counts as untouchable in the health score.
    reserved boolean NOT NULL DEFAULT false,
    archived boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS savings_goal_shelf_idx ON savings_goal (shelf_key, archived);

CREATE TABLE IF NOT EXISTS savings_contribution (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    goal_id uuid NOT NULL REFERENCES savings_goal (id) ON DELETE CASCADE,
    -- Negative takes money back out of the goal.
    amount_cents bigint NOT NULL CHECK (amount_cents <> 0),
    date date NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS savings_contribution_goal_idx ON savings_contribution (goal_id, date);
