-- Polar's gateway: client profiles, the Polaris API keys made from Polar and
-- the profile each is bound to, revocable URL tokens (kept only as a SHA-256),
-- and on PolarUsage who called through the gateway and whether the answer came
-- from its response cache.
--
-- Additive and rerunnable: new tables and nullable or defaulted columns, each
-- created only when missing. A deployment that never opens the screen has no
-- rows, and every existing usage row reads as an uncached call by nobody.
CREATE TABLE IF NOT EXISTS "PolarGatewayProfile" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "systemPrompt" TEXT NOT NULL DEFAULT '',
    "model" TEXT,
    "monthlyTokens" INTEGER,
    "monthlyRequests" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolarGatewayProfile_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "PolarGatewayProfile_userId_createdAt_idx" ON "PolarGatewayProfile"("userId", "createdAt");

ALTER TABLE "PolarGatewayProfile" DROP CONSTRAINT IF EXISTS "PolarGatewayProfile_userId_fkey";
ALTER TABLE "PolarGatewayProfile" ADD CONSTRAINT "PolarGatewayProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "PolarGatewayKey" (
    "apiKeyId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "profileId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolarGatewayKey_pkey" PRIMARY KEY ("apiKeyId")
);

CREATE INDEX IF NOT EXISTS "PolarGatewayKey_userId_createdAt_idx" ON "PolarGatewayKey"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "PolarGatewayKey_profileId_idx" ON "PolarGatewayKey"("profileId");

ALTER TABLE "PolarGatewayKey" DROP CONSTRAINT IF EXISTS "PolarGatewayKey_apiKeyId_fkey";
ALTER TABLE "PolarGatewayKey" ADD CONSTRAINT "PolarGatewayKey_apiKeyId_fkey" FOREIGN KEY ("apiKeyId") REFERENCES "ApiKey"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PolarGatewayKey" DROP CONSTRAINT IF EXISTS "PolarGatewayKey_userId_fkey";
ALTER TABLE "PolarGatewayKey" ADD CONSTRAINT "PolarGatewayKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PolarGatewayKey" DROP CONSTRAINT IF EXISTS "PolarGatewayKey_profileId_fkey";
ALTER TABLE "PolarGatewayKey" ADD CONSTRAINT "PolarGatewayKey_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "PolarGatewayProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "PolarGatewayToken" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tail" TEXT NOT NULL,
    "profileId" UUID,
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolarGatewayToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PolarGatewayToken_prefix_key" ON "PolarGatewayToken"("prefix");
CREATE UNIQUE INDEX IF NOT EXISTS "PolarGatewayToken_tokenHash_key" ON "PolarGatewayToken"("tokenHash");
CREATE INDEX IF NOT EXISTS "PolarGatewayToken_userId_createdAt_idx" ON "PolarGatewayToken"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "PolarGatewayToken_profileId_idx" ON "PolarGatewayToken"("profileId");

ALTER TABLE "PolarGatewayToken" DROP CONSTRAINT IF EXISTS "PolarGatewayToken_userId_fkey";
ALTER TABLE "PolarGatewayToken" ADD CONSTRAINT "PolarGatewayToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PolarGatewayToken" DROP CONSTRAINT IF EXISTS "PolarGatewayToken_profileId_fkey";
ALTER TABLE "PolarGatewayToken" ADD CONSTRAINT "PolarGatewayToken_profileId_fkey" FOREIGN KEY ("profileId") REFERENCES "PolarGatewayProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "PolarUsage" ADD COLUMN IF NOT EXISTS "apiKeyId" UUID;
ALTER TABLE "PolarUsage" ADD COLUMN IF NOT EXISTS "urlTokenId" UUID;
ALTER TABLE "PolarUsage" ADD COLUMN IF NOT EXISTS "profileId" UUID;
ALTER TABLE "PolarUsage" ADD COLUMN IF NOT EXISTS "cached" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS "PolarUsage_profileId_createdAt_idx" ON "PolarUsage"("profileId", "createdAt");
CREATE INDEX IF NOT EXISTS "PolarUsage_apiKeyId_createdAt_idx" ON "PolarUsage"("apiKeyId", "createdAt");
CREATE INDEX IF NOT EXISTS "PolarUsage_urlTokenId_createdAt_idx" ON "PolarUsage"("urlTokenId", "createdAt");
