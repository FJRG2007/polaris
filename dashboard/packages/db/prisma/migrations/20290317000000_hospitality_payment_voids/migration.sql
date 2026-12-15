-- A payment taken on a check that is still open and voided (the wrong table, the wrong way to pay):
-- the payment stays as it was written, and a refund row of kind 'void' names it. Additive: one
-- nullable column, its unique index (a payment is voided once) and its foreign key. Reverse: drop
-- the constraint "HospitalityRefund_paymentId_fkey", the index "HospitalityRefund_paymentId_key"
-- and the column "paymentId"; DROP COLUMN IF EXISTS "paymentId" removes all three.

ALTER TABLE "HospitalityRefund" ADD COLUMN IF NOT EXISTS "paymentId" UUID;
CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityRefund_paymentId_key" ON "HospitalityRefund"("paymentId");

DO $$ BEGIN
    ALTER TABLE "HospitalityRefund" ADD CONSTRAINT "HospitalityRefund_paymentId_fkey"
        FOREIGN KEY ("paymentId") REFERENCES "HospitalityPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
