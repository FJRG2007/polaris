-- Customer tabs: a check charged to an account and paid off later. Additive.
CREATE TABLE IF NOT EXISTS "HospitalityAccount" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "phone" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "limit" INTEGER NOT NULL DEFAULT 0,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "HospitalityAccount_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "HospitalityAccount_venueId_closedAt_idx" ON "HospitalityAccount"("venueId", "closedAt");

CREATE TABLE IF NOT EXISTS "HospitalityAccountSettlement" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "shiftId" UUID,
    "method" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "byId" UUID,
    "byName" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HospitalityAccountSettlement_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "HospitalityAccountSettlement_accountId_idx" ON "HospitalityAccountSettlement"("accountId");
CREATE INDEX IF NOT EXISTS "HospitalityAccountSettlement_shiftId_method_idx" ON "HospitalityAccountSettlement"("shiftId", "method");
DO $$ BEGIN
    ALTER TABLE "HospitalityAccountSettlement" ADD CONSTRAINT "HospitalityAccountSettlement_accountId_fkey"
        FOREIGN KEY ("accountId") REFERENCES "HospitalityAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "HospitalityPayment" ADD COLUMN IF NOT EXISTS "accountId" UUID;
CREATE INDEX IF NOT EXISTS "HospitalityPayment_accountId_idx" ON "HospitalityPayment"("accountId");

-- A settlement counted in a closed Z never changes, like a payment.
DROP TRIGGER IF EXISTS "HospitalityAccountSettlement_closed_shift" ON "HospitalityAccountSettlement";
CREATE TRIGGER "HospitalityAccountSettlement_closed_shift" BEFORE UPDATE OR DELETE ON "HospitalityAccountSettlement"
    FOR EACH ROW EXECUTE FUNCTION hospitality_refuse_closed_shift_child();
