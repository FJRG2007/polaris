-- Taxes, currency and cash rounding by country. Additive: every existing venue keeps
-- prices with tax included, no rounding and no classes (taxRates null), and every
-- existing product keeps its own rate (taxClass null), so nothing already sold or
-- on the menu changes.
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "country" TEXT NOT NULL DEFAULT '';
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "taxRates" JSONB;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "pricesIncludeTax" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "cashRoundingCents" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "HospitalityProduct" ADD COLUMN IF NOT EXISTS "taxClass" TEXT;

-- The order's own copy: an order opened with tax on top stays that way.
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "taxIncluded" BOOLEAN NOT NULL DEFAULT true;

-- What a closing cash payment settled by rounding (signed cents).
ALTER TABLE "HospitalityPayment" ADD COLUMN IF NOT EXISTS "rounding" INTEGER NOT NULL DEFAULT 0;

-- A paid order's tax mode is part of its money: immutable like its total.
CREATE OR REPLACE FUNCTION hospitality_refuse_paid_order_change() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' OR NEW."status" IS DISTINCT FROM OLD."status" OR NEW."total" IS DISTINCT FROM OLD."total"
        OR NEW."ticketNo" IS DISTINCT FROM OLD."ticketNo" OR NEW."discount"::text IS DISTINCT FROM OLD."discount"::text
        OR NEW."shiftId" IS DISTINCT FROM OLD."shiftId" OR NEW."taxIncluded" IS DISTINCT FROM OLD."taxIncluded" THEN
        RAISE EXCEPTION 'hospitality: a paid order cannot be changed' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
