-- AlterTable
ALTER TABLE "UserSecurity" ADD COLUMN IF NOT EXISTS "pendingCarriedIp" TEXT;
ALTER TABLE "UserSecurity" ADD COLUMN IF NOT EXISTS "pendingKeyVouched" BOOLEAN NOT NULL DEFAULT false;
