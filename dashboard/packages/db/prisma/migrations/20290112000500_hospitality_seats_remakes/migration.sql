-- Which guest at the table a line is for (0: shared), so a bill splits by seat,
-- and which sent line a remake replaces. Additive: every existing line is shared
-- and no remake. Reversible: DROP COLUMN "seat", "remakeOf".
ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "seat" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "remakeOf" UUID;
