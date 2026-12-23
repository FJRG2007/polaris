-- AlterTable
ALTER TABLE "AgentRun" ADD COLUMN IF NOT EXISTS "dispatchKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AgentRun_dispatchKey_key" ON "AgentRun"("dispatchKey");
