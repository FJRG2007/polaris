-- Cloud accounts as runner backends: one rented VM per job.
ALTER TABLE "CiBackend" ALTER COLUMN "connectionId" DROP NOT NULL;
ALTER TABLE "CiBackend" ADD COLUMN IF NOT EXISTS "cloudAccountId" UUID;
CREATE UNIQUE INDEX IF NOT EXISTS "CiBackend_cloudAccountId_key" ON "CiBackend"("cloudAccountId");
ALTER TABLE "CiBackend" DROP CONSTRAINT IF EXISTS "CiBackend_cloudAccountId_fkey";
ALTER TABLE "CiBackend" ADD CONSTRAINT "CiBackend_cloudAccountId_fkey"
    FOREIGN KEY ("cloudAccountId") REFERENCES "CloudAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "RunnerJob" ADD COLUMN IF NOT EXISTS "vmRegion" TEXT;
ALTER TABLE "RunnerJob" ADD COLUMN IF NOT EXISTS "vmHourlyPrice" DOUBLE PRECISION;
ALTER TABLE "RunnerJob" ADD COLUMN IF NOT EXISTS "vmCurrency" TEXT;
ALTER TABLE "RunnerJob" ADD COLUMN IF NOT EXISTS "vmDestroyedAt" TIMESTAMP(3);
