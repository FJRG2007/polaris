-- Cash drawers, void approval, ticket templates and per-method counts at the close.
-- Additive only: new nullable or defaulted columns; nothing existing changes. Safe to run twice.
-- Reverse:
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "cashDrawer";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "voidApproval";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "ticketTemplates";
--   ALTER TABLE "HospitalityShift" DROP COLUMN IF EXISTS "counts";
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "cashDrawer" JSONB;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "voidApproval" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "ticketTemplates" JSONB;
ALTER TABLE "HospitalityShift" ADD COLUMN IF NOT EXISTS "counts" JSONB;
