-- Per-device roles (handheld, pos, kds, customer). Additive: a nullable column
-- on links, a new default, and existing devices renamed to the role they
-- already were - terminal -> pos (took orders and payments), display -> kds
-- (a station's screen). The code reads the old names the same way, so a row
-- this did not reach still works.
-- Reverse: UPDATE "HospitalityDevice" SET "role" = 'terminal' WHERE "role" IN ('pos', 'handheld', 'customer');
--          UPDATE "HospitalityDevice" SET "role" = 'display' WHERE "role" = 'kds';
--          ALTER TABLE "HospitalityDevice" ALTER COLUMN "role" SET DEFAULT 'terminal';
--          ALTER TABLE "HospitalityDeviceLink" DROP COLUMN IF EXISTS "role";
ALTER TABLE "HospitalityDeviceLink" ADD COLUMN IF NOT EXISTS "role" TEXT;
ALTER TABLE "HospitalityDevice" ALTER COLUMN "role" SET DEFAULT 'handheld';
UPDATE "HospitalityDevice" SET "role" = 'pos' WHERE "role" = 'terminal';
UPDATE "HospitalityDevice" SET "role" = 'kds' WHERE "role" = 'display';
