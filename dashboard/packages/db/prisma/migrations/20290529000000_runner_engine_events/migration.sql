-- The events taken in for running workflows without GitHub Actions.
ALTER TABLE "RunnerCiState" ADD COLUMN IF NOT EXISTS "engine" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "RunnerCiState" ADD COLUMN IF NOT EXISTS "seen" JSONB;
ALTER TABLE "RunnerCiState" ADD COLUMN IF NOT EXISTS "seenAt" TIMESTAMP(3);
ALTER TABLE "RunnerCiState" ADD COLUMN IF NOT EXISTS "hookAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "RunnerEngineEvent" (
    "id" UUID NOT NULL,
    "repoKey" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ref" TEXT NOT NULL,
    "sha" TEXT NOT NULL,
    "baseRef" TEXT,
    "number" INTEGER,
    "action" TEXT,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RunnerEngineEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "RunnerEngineEvent_repoKey_key_key" ON "RunnerEngineEvent"("repoKey", "key");
CREATE INDEX IF NOT EXISTS "RunnerEngineEvent_createdAt_idx" ON "RunnerEngineEvent"("createdAt");
