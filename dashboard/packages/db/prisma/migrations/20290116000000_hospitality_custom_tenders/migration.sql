-- Custom tenders and tips. Additive and safe to run twice: three venue columns
-- with defaults (a venue that never set them takes no tips and has only the
-- built-in tenders) and one refund column (the tip given back, 0 on every
-- refund made before it).
-- Reverse: ALTER TABLE "HospitalityRefund" DROP COLUMN IF EXISTS "tip";
--          ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "tipPercents";
--          ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "tipsEnabled";
--          ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "tenders";
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "tenders" JSONB;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "tipsEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "tipPercents" INTEGER[] NOT NULL DEFAULT ARRAY[5, 10, 15]::INTEGER[];
ALTER TABLE "HospitalityRefund" ADD COLUMN IF NOT EXISTS "tip" INTEGER NOT NULL DEFAULT 0;
