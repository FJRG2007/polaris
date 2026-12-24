-- The session risk and trust engine: one row per session it has judged, and the
-- devices each account has been used from. Additive only; a session without a
-- row is judged exactly as before.
CREATE TABLE IF NOT EXISTS "SessionRisk" (
    "sessionId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "issuedPlatform" TEXT,
    "rotorIssued" INTEGER NOT NULL DEFAULT 0,
    "rotorSeen" INTEGER NOT NULL DEFAULT 0,
    "rotorSeenAt" TIMESTAMP(3),
    "keyId" TEXT,
    "pendingKeyId" TEXT,
    "provenAt" TIMESTAMP(3),
    "proofOverdueSince" TIMESTAMP(3),
    "dbscId" TEXT,
    "dbscKey" JSONB,
    "dbscOverdueSince" TIMESTAMP(3),
    "privateMode" BOOLEAN,
    "fingerprint" JSONB,
    "addressTrail" JSONB NOT NULL DEFAULT '[]',
    "score" INTEGER NOT NULL DEFAULT 0,
    "level" TEXT NOT NULL DEFAULT 'low',
    "reasons" JSONB NOT NULL DEFAULT '[]',
    "deviceState" TEXT,
    "ceilingMinutes" INTEGER,
    "stepUpFactor" DOUBLE PRECISION,
    "policyReasons" JSONB NOT NULL DEFAULT '[]',
    "extensionAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SessionRisk_pkey" PRIMARY KEY ("sessionId")
);
CREATE INDEX IF NOT EXISTS "SessionRisk_userId_idx" ON "SessionRisk"("userId");
ALTER TABLE "SessionRisk" DROP CONSTRAINT IF EXISTS "SessionRisk_sessionId_fkey";
ALTER TABLE "SessionRisk" ADD CONSTRAINT "SessionRisk_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "SessionState"("sessionId") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "RiskDevice" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "mark" TEXT NOT NULL,
    "sessions" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "flaggedAt" TIMESTAMP(3),
    "flaggedReason" TEXT,
    CONSTRAINT "RiskDevice_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RiskDevice_userId_mark_key" ON "RiskDevice"("userId", "mark");
CREATE INDEX IF NOT EXISTS "RiskDevice_lastSeenAt_idx" ON "RiskDevice"("lastSeenAt");
ALTER TABLE "RiskDevice" DROP CONSTRAINT IF EXISTS "RiskDevice_userId_fkey";
ALTER TABLE "RiskDevice" ADD CONSTRAINT "RiskDevice_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
