-- Cash drawers, void approval, ticket templates and per-method counts at the close.
-- Additive only: new nullable or defaulted columns; nothing existing changes. Safe to run twice.
--
-- Void approval: until now voiding what the kitchen already had always asked a manager's PIN.
-- The column is added with DEFAULT true so every venue that already exists keeps asking, then
-- the default becomes false so only venues created from here on start without it. On a second
-- run the ADD is skipped (existing values stay) and SET DEFAULT is a no-op.
--
-- Reverse:
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "cashDrawer";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "voidApproval";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "ticketTemplates";
--   ALTER TABLE "HospitalityShift" DROP COLUMN IF EXISTS "counts";
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "cashDrawer" JSONB;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "voidApproval" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "HospitalityVenue" ALTER COLUMN "voidApproval" SET DEFAULT false;
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "ticketTemplates" JSONB;
ALTER TABLE "HospitalityShift" ADD COLUMN IF NOT EXISTS "counts" JSONB;
