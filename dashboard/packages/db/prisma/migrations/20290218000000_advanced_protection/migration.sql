-- AlterTable
ALTER TABLE "UserSecurity" ADD COLUMN IF NOT EXISTS "advancedProtectionAt" TIMESTAMP(3);
ALTER TABLE "UserSecurity" ADD COLUMN IF NOT EXISTS "polarLockdown" BOOLEAN NOT NULL DEFAULT false;
