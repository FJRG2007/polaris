-- Booking pages: the rules beyond weekly hours, an optional access code, and
-- per-booking reminder and account tracking. Additive: new columns with
-- defaults that read as the behavior every existing page already had ("{}" is
-- every rule at its default, "" is no access code). Written to be rerunnable.

-- AlterTable
ALTER TABLE "CalendarBookingPage" ADD COLUMN IF NOT EXISTS "rules" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "CalendarBookingPage" ADD COLUMN IF NOT EXISTS "accessCodeHash" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "CalendarBooking" ADD COLUMN IF NOT EXISTS "userId" UUID;
ALTER TABLE "CalendarBooking" ADD COLUMN IF NOT EXISTS "remindersSent" TEXT NOT NULL DEFAULT '[]';

-- CreateIndex
CREATE INDEX IF NOT EXISTS "CalendarBooking_pageId_email_idx" ON "CalendarBooking"("pageId", "email");
CREATE INDEX IF NOT EXISTS "CalendarBooking_status_start_idx" ON "CalendarBooking"("status", "start");
