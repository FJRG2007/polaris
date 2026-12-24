-- AlterTable
ALTER TABLE "SessionState" ADD COLUMN IF NOT EXISTS "browserMark" TEXT;
ALTER TABLE "SessionState" ADD COLUMN IF NOT EXISTS "machineMark" TEXT;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SessionState_browserMark_idx" ON "SessionState"("browserMark");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "SessionState_machineMark_idx" ON "SessionState"("machineMark");
