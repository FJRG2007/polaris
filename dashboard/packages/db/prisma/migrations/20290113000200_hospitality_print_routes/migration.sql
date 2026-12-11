-- Backup printers: the printer each paper went to, by its job key, so a retry
-- of a ticket that already came out on the backup does not print a second copy
-- on the usual printer once it answers again. Rows older than a week are swept.
-- Additive. Reversible: DROP TABLE "HospitalityPrintRoute".
CREATE TABLE IF NOT EXISTS "HospitalityPrintRoute" (
    "jobKey" TEXT NOT NULL,
    "printerId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HospitalityPrintRoute_pkey" PRIMARY KEY ("jobKey")
);
CREATE INDEX IF NOT EXISTS "HospitalityPrintRoute_createdAt_idx" ON "HospitalityPrintRoute"("createdAt");
