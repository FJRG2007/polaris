-- AlterTable
ALTER TABLE "AgentRun" ADD COLUMN "dispatchKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "AgentRun_dispatchKey_key" ON "AgentRun"("dispatchKey");
