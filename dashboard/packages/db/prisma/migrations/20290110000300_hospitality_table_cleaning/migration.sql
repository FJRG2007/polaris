-- A table left to clean after its check is paid. Additive: every table starts clean.
ALTER TABLE "HospitalityTable" ADD COLUMN IF NOT EXISTS "dirtySince" TIMESTAMP(3);
