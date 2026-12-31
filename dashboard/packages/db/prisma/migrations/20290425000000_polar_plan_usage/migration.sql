-- Plan usage of a person's own AI accounts: the last reading of each and two
-- weeks of samples. Additive.
CREATE TABLE IF NOT EXISTS "PolarPlanUsage" (
    "keyId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "reading" JSONB,
    "history" JSONB NOT NULL DEFAULT '[]',
    "checkedAt" TIMESTAMP(3),
    "nextReadAt" TIMESTAMP(3) NOT NULL,
    "viewedAt" TIMESTAMP(3) NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "PolarPlanUsage_pkey" PRIMARY KEY ("keyId"),
    CONSTRAINT "PolarPlanUsage_keyId_fkey" FOREIGN KEY ("keyId")
        REFERENCES "UserModelKey"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "PolarPlanUsage_nextReadAt_idx" ON "PolarPlanUsage"("nextReadAt");
