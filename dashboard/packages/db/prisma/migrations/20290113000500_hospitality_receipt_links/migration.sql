-- The receipt a customer opens from the QR on the paper or the customer screen:
-- a random token per paid check, made the first time it is asked for. Additive:
-- every existing check has none until then. Reversible: DROP INDEX
-- "HospitalityOrder_receiptToken_key" and DROP COLUMN "receiptToken".
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "receiptToken" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityOrder_receiptToken_key" ON "HospitalityOrder"("receiptToken");
