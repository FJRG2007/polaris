-- Booking pages at Calendly parity: guests, round-robin hosts, follow-up
-- emails, single-use links, text reminders and routing forms. Additive: new
-- columns with defaults that read as what every existing booking already was,
-- and two new tables. Written to be rerunnable.

-- AlterTable
ALTER TABLE "CalendarBooking" ADD COLUMN IF NOT EXISTS "guests" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "CalendarBooking" ADD COLUMN IF NOT EXISTS "hostId" UUID;
ALTER TABLE "CalendarBooking" ADD COLUMN IF NOT EXISTS "followUpsSent" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "CalendarBooking" ADD COLUMN IF NOT EXISTS "linkId" UUID;
ALTER TABLE "CalendarBooking" ADD COLUMN IF NOT EXISTS "phone" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE IF NOT EXISTS "CalendarBookingLink" (
    "id" UUID NOT NULL,
    "pageId" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "usedAt" TIMESTAMP(3),
    "bookingId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CalendarBookingLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CalendarRoutingForm" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "questions" TEXT NOT NULL DEFAULT '[]',
    "routes" TEXT NOT NULL DEFAULT '[]',
    "fallbackPageId" UUID,
    "fallbackMessage" TEXT NOT NULL DEFAULT '',
    "askContact" BOOLEAN NOT NULL DEFAULT true,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CalendarRoutingForm_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CalendarBooking_status_end_idx" ON "CalendarBooking"("status", "end");
CREATE UNIQUE INDEX IF NOT EXISTS "CalendarBookingLink_token_key" ON "CalendarBookingLink"("token");
CREATE INDEX IF NOT EXISTS "CalendarBookingLink_pageId_createdAt_idx" ON "CalendarBookingLink"("pageId", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "CalendarRoutingForm_slug_key" ON "CalendarRoutingForm"("slug");
CREATE INDEX IF NOT EXISTS "CalendarRoutingForm_ownerId_idx" ON "CalendarRoutingForm"("ownerId");

-- AddForeignKey
ALTER TABLE "CalendarBookingLink" DROP CONSTRAINT IF EXISTS "CalendarBookingLink_pageId_fkey";
ALTER TABLE "CalendarBookingLink" ADD CONSTRAINT "CalendarBookingLink_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "CalendarBookingPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CalendarRoutingForm" DROP CONSTRAINT IF EXISTS "CalendarRoutingForm_ownerId_fkey";
ALTER TABLE "CalendarRoutingForm" ADD CONSTRAINT "CalendarRoutingForm_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
