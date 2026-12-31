-- Services and databases that keep going down: why, how many times, and what they printed.
CREATE TABLE IF NOT EXISTS "ServiceCrash" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "serviceId" UUID NOT NULL,
    "openKey" TEXT,
    "state" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "exitCode" INTEGER,
    "restarts" INTEGER NOT NULL DEFAULT 0,
    "lastCount" INTEGER NOT NULL DEFAULT 0,
    "line" TEXT,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notifiedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "ServiceCrash_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ServiceCrash_openKey_key" ON "ServiceCrash"("openKey");
CREATE INDEX IF NOT EXISTS "ServiceCrash_serviceId_openKey_idx" ON "ServiceCrash"("serviceId", "openKey");
CREATE INDEX IF NOT EXISTS "ServiceCrash_endedAt_idx" ON "ServiceCrash"("endedAt");
