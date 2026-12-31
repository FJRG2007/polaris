-- CreateTable
CREATE TABLE IF NOT EXISTS "PolarRule" (
    "id" UUID NOT NULL,
    "level" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL DEFAULT '',
    "position" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "PolarRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PolarRuleVersion" (
    "id" UUID NOT NULL,
    "ruleId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "change" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "definition" JSONB NOT NULL,
    "changedById" UUID,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolarRuleVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PolarRuleMatch" (
    "id" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ruleId" UUID NOT NULL,
    "ruleName" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "userId" UUID,
    "phase" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "surface" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "sample" TEXT NOT NULL,
    "watching" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "PolarRuleMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PolarRuleGrant" (
    "userId" UUID NOT NULL,
    "ask" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolarRuleGrant_pkey" PRIMARY KEY ("userId","ask")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PolarRuleState" (
    "id" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PolarRuleState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PolarRule_level_ownerId_position_idx" ON "PolarRule"("level", "ownerId", "position");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "PolarRuleVersion_ruleId_version_key" ON "PolarRuleVersion"("ruleId", "version");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PolarRuleMatch_level_ownerId_at_id_idx" ON "PolarRuleMatch"("level", "ownerId", "at", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PolarRuleMatch_ruleId_at_idx" ON "PolarRuleMatch"("ruleId", "at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PolarRuleMatch_at_idx" ON "PolarRuleMatch"("at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PolarRuleGrant_expiresAt_idx" ON "PolarRuleGrant"("expiresAt");

-- AddForeignKey
ALTER TABLE "PolarRuleVersion" DROP CONSTRAINT IF EXISTS "PolarRuleVersion_ruleId_fkey";
ALTER TABLE "PolarRuleVersion" ADD CONSTRAINT "PolarRuleVersion_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "PolarRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PolarRuleMatch" DROP CONSTRAINT IF EXISTS "PolarRuleMatch_userId_fkey";
ALTER TABLE "PolarRuleMatch" ADD CONSTRAINT "PolarRuleMatch_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PolarRuleGrant" DROP CONSTRAINT IF EXISTS "PolarRuleGrant_userId_fkey";
ALTER TABLE "PolarRuleGrant" ADD CONSTRAINT "PolarRuleGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
