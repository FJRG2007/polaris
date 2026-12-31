-- Kitchen paper owed to a station, kept until it is out. Additive: nothing
-- existing changes, and rounds sent before this are left as they are.
-- Reverse: DROP TABLE IF EXISTS "HospitalityPrintJob";
-- Rerunnable: every statement can run again after a failed attempt.

-- CreateTable
CREATE TABLE IF NOT EXISTS "HospitalityPrintJob" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'kitchen',
    "lineIds" UUID[],
    "notice" JSONB,
    "stations" TEXT[],
    "hostJobs" JSONB NOT NULL DEFAULT '[]',
    "state" TEXT NOT NULL DEFAULT 'pending',
    "problem" TEXT NOT NULL DEFAULT '',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "round" INTEGER NOT NULL DEFAULT 0,
    "reprint" BOOLEAN NOT NULL DEFAULT false,
    "language" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "actorName" TEXT NOT NULL DEFAULT '',
    "nextAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HospitalityPrintJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "HospitalityPrintJob_state_nextAt_idx" ON "HospitalityPrintJob"("state", "nextAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "HospitalityPrintJob_venueId_state_idx" ON "HospitalityPrintJob"("venueId", "state");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "HospitalityPrintJob_orderId_idx" ON "HospitalityPrintJob"("orderId");

-- AddForeignKey
ALTER TABLE "HospitalityPrintJob" DROP CONSTRAINT IF EXISTS "HospitalityPrintJob_venueId_fkey";
ALTER TABLE "HospitalityPrintJob" ADD CONSTRAINT "HospitalityPrintJob_venueId_fkey" FOREIGN KEY ("venueId") REFERENCES "HospitalityVenue"("id") ON DELETE CASCADE ON UPDATE CASCADE;
