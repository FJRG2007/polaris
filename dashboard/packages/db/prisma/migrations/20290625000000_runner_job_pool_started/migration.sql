-- CreateIndex
CREATE INDEX IF NOT EXISTS "RunnerJob_poolId_startedAt_idx" ON "RunnerJob"("poolId", "startedAt");
