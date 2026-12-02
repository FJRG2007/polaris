-- Self-order from the table's QR and the counter's kiosk: each venue's two switches
-- (off, and with a waiter's approval, so no install takes guest orders on its update),
-- each table's ordering link, the guest rounds and the guests' calls. Additive only.
-- Safe to run twice.
-- Reverse:
--   DROP TABLE IF EXISTS "HospitalityGuestCall";
--   DROP TABLE IF EXISTS "HospitalityGuestRound";
--   DROP INDEX IF EXISTS "HospitalityTable_orderToken_key";
--   ALTER TABLE "HospitalityTable" DROP COLUMN IF EXISTS "orderToken";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "selfOrderApproval";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "selfOrderEnabled";
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "selfOrderEnabled" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "selfOrderApproval" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "HospitalityTable" ADD COLUMN IF NOT EXISTS "orderToken" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityTable_orderToken_key" ON "HospitalityTable"("orderToken");

CREATE TABLE IF NOT EXISTS "HospitalityGuestRound" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "tableId" UUID,
    "orderId" UUID,
    "openedOrder" BOOLEAN NOT NULL DEFAULT false,
    "phoneId" TEXT NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "lines" JSONB NOT NULL,
    "total" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reason" TEXT NOT NULL DEFAULT '',
    "decidedAt" TIMESTAMP(3),
    "decidedByName" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HospitalityGuestRound_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "HospitalityGuestRound_venueId_status_createdAt_idx" ON "HospitalityGuestRound"("venueId", "status", "createdAt");

CREATE INDEX IF NOT EXISTS "HospitalityGuestRound_tableId_status_idx" ON "HospitalityGuestRound"("tableId", "status");

CREATE INDEX IF NOT EXISTS "HospitalityGuestRound_phoneId_createdAt_idx" ON "HospitalityGuestRound"("phoneId", "createdAt");

CREATE TABLE IF NOT EXISTS "HospitalityGuestCall" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "tableId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),
    "doneByName" TEXT NOT NULL DEFAULT '',
    CONSTRAINT "HospitalityGuestCall_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "HospitalityGuestCall_venueId_doneAt_idx" ON "HospitalityGuestCall"("venueId", "doneAt");

CREATE INDEX IF NOT EXISTS "HospitalityGuestCall_tableId_kind_doneAt_idx" ON "HospitalityGuestCall"("tableId", "kind", "doneAt");
