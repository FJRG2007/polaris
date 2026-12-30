-- Quotas on what an account may hold in an app, and suspensions from one app.
CREATE TABLE IF NOT EXISTS "ResourceQuota" (
    "id" UUID NOT NULL,
    "principalType" TEXT NOT NULL,
    "principalId" UUID NOT NULL,
    "limitId" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "updatedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResourceQuota_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ResourceQuota_principalType_principalId_limitId_key" ON "ResourceQuota"("principalType", "principalId", "limitId");

CREATE TABLE IF NOT EXISTS "AppSuspension" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "app" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT '',
    "permissions" TEXT NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "until" TIMESTAMP(3),
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "liftedAt" TIMESTAMP(3),
    "liftedById" UUID,

    CONSTRAINT "AppSuspension_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "AppSuspension_userId_liftedAt_idx" ON "AppSuspension"("userId", "liftedAt");

ALTER TABLE "AppSuspension" DROP CONSTRAINT IF EXISTS "AppSuspension_userId_fkey";
ALTER TABLE "AppSuspension" ADD CONSTRAINT "AppSuspension_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What an account's automation quotas count.
CREATE INDEX IF NOT EXISTS "Automation_createdById_enabled_idx" ON "Automation"("createdById", "enabled");
