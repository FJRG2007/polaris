-- AlterTable
ALTER TABLE "UserSecurity" ADD COLUMN IF NOT EXISTS "pendingSignInSessionId" TEXT;

-- CreateTable
CREATE TABLE IF NOT EXISTS "DesktopSignInGrant" (
    "id" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "challenge" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "approvedBySessionId" UUID NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DesktopSignInGrant_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "DesktopSignInGrant_codeHash_key" ON "DesktopSignInGrant"("codeHash");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "DesktopSignInGrant_expiresAt_idx" ON "DesktopSignInGrant"("expiresAt");
