-- AlterTable
ALTER TABLE "UserSecurity" ADD COLUMN IF NOT EXISTS "securityProfileRules" JSONB;
