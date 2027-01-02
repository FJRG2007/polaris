-- Scheduled jobs of services on another server, run by that server.
ALTER TABLE "ServiceCron" ADD COLUMN IF NOT EXISTS "runsOnHostId" UUID;
ALTER TABLE "ServiceCron" ADD COLUMN IF NOT EXISTS "runsSince" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "ServiceCron_runsOnHostId_idx" ON "ServiceCron"("runsOnHostId");

ALTER TABLE "ServiceCronRun" ADD COLUMN IF NOT EXISTS "serverKey" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "ServiceCronRun_serverKey_key" ON "ServiceCronRun"("serverKey");
