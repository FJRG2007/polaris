-- The staff time clock (Spain's registro de jornada): clock events, managers'
-- amendments and the NFC tags people clock with, plus the weekly hours overtime
-- is counted against. Additive only: two nullable columns and three new tables;
-- nothing existing changes. The events and amendments are append-only in the
-- database itself, kept at least four years. Safe to run twice.
-- Reverse:
--   DROP TABLE IF EXISTS "HospitalityClockTag";
--   DROP TABLE IF EXISTS "HospitalityClockAmendment";
--   DROP TABLE IF EXISTS "HospitalityClockEvent";
--   DROP FUNCTION IF EXISTS hospitality_clock_keep();
--   ALTER TABLE "HospitalityStaff" DROP COLUMN IF EXISTS "weeklyMinutes";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "clockWeeklyMinutes";
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "clockWeeklyMinutes" INTEGER;
ALTER TABLE "HospitalityStaff" ADD COLUMN IF NOT EXISTS "weeklyMinutes" INTEGER;

CREATE TABLE IF NOT EXISTS "HospitalityClockEvent" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "staffId" UUID NOT NULL,
    "staffName" TEXT NOT NULL DEFAULT '',
    "kind" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "deviceAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "method" TEXT NOT NULL DEFAULT 'tap',
    "verified" BOOLEAN NOT NULL DEFAULT true,
    "deviceId" UUID,
    "actorName" TEXT NOT NULL DEFAULT '',
    "actorKind" TEXT NOT NULL DEFAULT 'device',

    CONSTRAINT "HospitalityClockEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "HospitalityClockEvent_venueId_at_idx" ON "HospitalityClockEvent"("venueId", "at");
CREATE INDEX IF NOT EXISTS "HospitalityClockEvent_staffId_at_idx" ON "HospitalityClockEvent"("staffId", "at");

CREATE TABLE IF NOT EXISTS "HospitalityClockAmendment" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "staffId" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "targetId" UUID,
    "kind" TEXT,
    "at" TIMESTAMP(3),
    "reason" TEXT NOT NULL,
    "authorId" UUID,
    "authorName" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HospitalityClockAmendment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "HospitalityClockAmendment_venueId_createdAt_idx" ON "HospitalityClockAmendment"("venueId", "createdAt");
CREATE INDEX IF NOT EXISTS "HospitalityClockAmendment_staffId_at_idx" ON "HospitalityClockAmendment"("staffId", "at");

CREATE TABLE IF NOT EXISTS "HospitalityClockTag" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "staffId" UUID NOT NULL,
    "hash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HospitalityClockTag_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityClockTag_venueId_hash_key" ON "HospitalityClockTag"("venueId", "hash");
CREATE INDEX IF NOT EXISTS "HospitalityClockTag_staffId_idx" ON "HospitalityClockTag"("staffId");

-- The record is kept four years (RDL 8/2019): no update ever, and no delete of a
-- row younger than that, whatever code reaches the table. The column named by
-- the trigger is the time the row is about.
CREATE OR REPLACE FUNCTION hospitality_clock_keep() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' AND (to_jsonb(OLD)->>TG_ARGV[0])::timestamp < (now() AT TIME ZONE 'UTC') - interval '4 years' THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'hospitality: % is a time record kept four years and cannot be changed', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "HospitalityClockEvent_append_only" ON "HospitalityClockEvent";
CREATE TRIGGER "HospitalityClockEvent_append_only" BEFORE UPDATE OR DELETE ON "HospitalityClockEvent"
    FOR EACH ROW EXECUTE FUNCTION hospitality_clock_keep('at');

DROP TRIGGER IF EXISTS "HospitalityClockAmendment_append_only" ON "HospitalityClockAmendment";
CREATE TRIGGER "HospitalityClockAmendment_append_only" BEFORE UPDATE OR DELETE ON "HospitalityClockAmendment"
    FOR EACH ROW EXECUTE FUNCTION hospitality_clock_keep('createdAt');
