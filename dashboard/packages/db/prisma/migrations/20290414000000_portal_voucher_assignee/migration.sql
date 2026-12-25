-- AlterTable
ALTER TABLE "RouterPortalVoucher" ADD COLUMN IF NOT EXISTS "assignedName" TEXT;
ALTER TABLE "RouterPortalVoucher" ADD COLUMN IF NOT EXISTS "assignedContact" TEXT;
ALTER TABLE "RouterPortalVoucher" ADD COLUMN IF NOT EXISTS "usedSeconds" INTEGER;
ALTER TABLE "RouterPortalVoucher" ADD COLUMN IF NOT EXISTS "usedBytes" BIGINT;
ALTER TABLE "RouterPortalVoucher" ADD COLUMN IF NOT EXISTS "spentAt" TIMESTAMP(3);
