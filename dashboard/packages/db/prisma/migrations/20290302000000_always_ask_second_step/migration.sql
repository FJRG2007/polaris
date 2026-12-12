-- AlterTable
ALTER TABLE "UserSecurity" ADD COLUMN IF NOT EXISTS "alwaysAskSecondStep" BOOLEAN NOT NULL DEFAULT false;
