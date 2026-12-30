-- Incident impacts, postmortems, automatic incidents, reminders, recurring
-- maintenance with updates, and incident templates. Additive only.
ALTER TABLE "StatusPage" ADD COLUMN IF NOT EXISTS "autoIncidents" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "StatusPage" ADD COLUMN IF NOT EXISTS "autoIncidentLocale" TEXT NOT NULL DEFAULT 'en-US';
ALTER TABLE "StatusPage" ADD COLUMN IF NOT EXISTS "remindHours" INTEGER NOT NULL DEFAULT 24;

ALTER TABLE "StatusIncident" ADD COLUMN IF NOT EXISTS "componentImpacts" JSONB NOT NULL DEFAULT '{}';
ALTER TABLE "StatusIncident" ADD COLUMN IF NOT EXISTS "commander" TEXT NOT NULL DEFAULT '';
ALTER TABLE "StatusIncident" ADD COLUMN IF NOT EXISTS "postmortem" TEXT NOT NULL DEFAULT '';
ALTER TABLE "StatusIncident" ADD COLUMN IF NOT EXISTS "autoComponentId" UUID;
ALTER TABLE "StatusIncident" ADD COLUMN IF NOT EXISTS "remindedAt" TIMESTAMP(3);

ALTER TABLE "StatusMaintenance" ADD COLUMN IF NOT EXISTS "recurrence" TEXT NOT NULL DEFAULT '';
ALTER TABLE "StatusMaintenance" ADD COLUMN IF NOT EXISTS "recurrenceAnchor" TIMESTAMP(3);
ALTER TABLE "StatusMaintenance" ADD COLUMN IF NOT EXISTS "recurrenceUntil" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "StatusMaintenanceUpdate" (
    "id" UUID NOT NULL,
    "maintenanceId" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StatusMaintenanceUpdate_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "StatusMaintenanceUpdate_maintenanceId_createdAt_idx" ON "StatusMaintenanceUpdate"("maintenanceId", "createdAt");
ALTER TABLE "StatusMaintenanceUpdate" DROP CONSTRAINT IF EXISTS "StatusMaintenanceUpdate_maintenanceId_fkey";
ALTER TABLE "StatusMaintenanceUpdate" ADD CONSTRAINT "StatusMaintenanceUpdate_maintenanceId_fkey"
    FOREIGN KEY ("maintenanceId") REFERENCES "StatusMaintenance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "StatusTemplate" (
    "id" UUID NOT NULL,
    "pageId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "impact" TEXT NOT NULL DEFAULT 'minor',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StatusTemplate_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "StatusTemplate_pageId_createdAt_idx" ON "StatusTemplate"("pageId", "createdAt");
ALTER TABLE "StatusTemplate" DROP CONSTRAINT IF EXISTS "StatusTemplate_pageId_fkey";
ALTER TABLE "StatusTemplate" ADD CONSTRAINT "StatusTemplate_pageId_fkey"
    FOREIGN KEY ("pageId") REFERENCES "StatusPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
