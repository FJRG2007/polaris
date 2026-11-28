-- Money given back on a paid check, a paid check reopened, and a table that left without paying.
-- Additive: a new append-only table, one nullable column, and triggers that keep a walk-out
-- as fixed as a paid check. Reverse: drop the two triggers and their functions, the column and the table.

CREATE TABLE IF NOT EXISTS "HospitalityRefund" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "shiftId" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'refund',
    "method" TEXT NOT NULL,
    "accountId" UUID,
    "amount" INTEGER NOT NULL,
    "lineIds" UUID[] DEFAULT ARRAY[]::UUID[],
    "reason" TEXT NOT NULL,
    "approvedById" UUID,
    "approvedByName" TEXT NOT NULL DEFAULT '',
    "byId" UUID,
    "byName" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HospitalityRefund_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "HospitalityRefund_amount_check" CHECK ("amount" > 0)
);

CREATE INDEX IF NOT EXISTS "HospitalityRefund_orderId_idx" ON "HospitalityRefund"("orderId");
CREATE INDEX IF NOT EXISTS "HospitalityRefund_shiftId_method_idx" ON "HospitalityRefund"("shiftId", "method");
CREATE INDEX IF NOT EXISTS "HospitalityRefund_accountId_idx" ON "HospitalityRefund"("accountId");
CREATE INDEX IF NOT EXISTS "HospitalityRefund_createdAt_idx" ON "HospitalityRefund"("createdAt");

DO $$ BEGIN
    ALTER TABLE "HospitalityRefund" ADD CONSTRAINT "HospitalityRefund_orderId_fkey"
        FOREIGN KEY ("orderId") REFERENCES "HospitalityOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A refund is a record of money that left: never edited, never removed.
CREATE OR REPLACE FUNCTION hospitality_refuse_refund_change() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'hospitality: a refund cannot be changed' USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "HospitalityRefund_append_only" ON "HospitalityRefund";
CREATE TRIGGER "HospitalityRefund_append_only" BEFORE UPDATE OR DELETE ON "HospitalityRefund"
    FOR EACH ROW EXECUTE FUNCTION hospitality_refuse_refund_change();

-- The check a reopened one was copied from.
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "reopenedFrom" UUID;
CREATE INDEX IF NOT EXISTS "HospitalityOrder_reopenedFrom_idx" ON "HospitalityOrder"("reopenedFrom");

-- A walk-out is closed like a paid check: its status, total and shift stay as written.
DROP TRIGGER IF EXISTS "HospitalityOrder_walkout" ON "HospitalityOrder";
CREATE TRIGGER "HospitalityOrder_walkout" BEFORE UPDATE OR DELETE ON "HospitalityOrder"
    FOR EACH ROW WHEN (OLD."status" = 'walkout') EXECUTE FUNCTION hospitality_refuse_paid_order_change();

CREATE OR REPLACE FUNCTION hospitality_refuse_walkout_line_change() RETURNS trigger AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM "HospitalityOrder" o WHERE o."id" = OLD."orderId" AND o."status" = 'walkout') AND (
        TG_OP = 'DELETE' OR NEW."orderId" IS DISTINCT FROM OLD."orderId" OR NEW."quantity" IS DISTINCT FROM OLD."quantity"
        OR NEW."unitPrice" IS DISTINCT FROM OLD."unitPrice" OR NEW."discount"::text IS DISTINCT FROM OLD."discount"::text
        OR (NEW."status" = 'void') IS DISTINCT FROM (OLD."status" = 'void')
    ) THEN
        RAISE EXCEPTION 'hospitality: a line of a closed order cannot be changed' USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "HospitalityOrderLine_walkout" ON "HospitalityOrderLine";
CREATE TRIGGER "HospitalityOrderLine_walkout" BEFORE UPDATE OR DELETE ON "HospitalityOrderLine"
    FOR EACH ROW EXECUTE FUNCTION hospitality_refuse_walkout_line_change();
