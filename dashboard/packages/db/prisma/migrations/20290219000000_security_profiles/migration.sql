-- AlterTable
ALTER TABLE "UserSecurity" ADD COLUMN IF NOT EXISTS "securityProfile" TEXT;
ALTER TABLE "UserSecurity" ADD COLUMN IF NOT EXISTS "securityProfileAt" TIMESTAMP(3);
