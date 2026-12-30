-- Monitors become their own thing (Watch > Monitors): a status page shows the
-- ones linked to its services. Additive: no row or column is removed, and every
-- existing check keeps running and stays on its page.
ALTER TABLE "StatusCheck"
    ADD COLUMN IF NOT EXISTS "name" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "tags" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN IF NOT EXISTS "maintenanceStartsAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "maintenanceEndsAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "createdById" UUID,
    ADD COLUMN IF NOT EXISTS "failingSince" TIMESTAMP(3);

-- A monitor no longer belongs to one service, so deleting a service must not
-- delete it.
ALTER TABLE "StatusCheck" DROP CONSTRAINT IF EXISTS "StatusCheck_componentId_fkey";
ALTER TABLE "StatusCheck" ALTER COLUMN "componentId" DROP NOT NULL;

CREATE INDEX IF NOT EXISTS "StatusCheck_name_id_idx" ON "StatusCheck"("name", "id");

CREATE TABLE IF NOT EXISTS "StatusMonitorLink" (
    "componentId" UUID NOT NULL,
    "checkId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "StatusMonitorLink_pkey" PRIMARY KEY ("componentId", "checkId"),
    CONSTRAINT "StatusMonitorLink_componentId_fkey" FOREIGN KEY ("componentId")
        REFERENCES "StatusComponent"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "StatusMonitorLink_checkId_fkey" FOREIGN KEY ("checkId")
        REFERENCES "StatusCheck"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "StatusMonitorLink_checkId_idx" ON "StatusMonitorLink"("checkId");

CREATE TABLE IF NOT EXISTS "MonitorOutage" (
    "id" UUID NOT NULL,
    "checkId" UUID NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "error" TEXT,
    CONSTRAINT "MonitorOutage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MonitorOutage_checkId_fkey" FOREIGN KEY ("checkId")
        REFERENCES "StatusCheck"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "MonitorOutage_checkId_startedAt_idx" ON "MonitorOutage"("checkId", "startedAt");
CREATE INDEX IF NOT EXISTS "MonitorOutage_endedAt_idx" ON "MonitorOutage"("endedAt");

-- Backfill: every check stays on the service it was on, and takes its name.
INSERT INTO "StatusMonitorLink" ("componentId", "checkId", "createdAt")
SELECT "componentId", "id", "createdAt" FROM "StatusCheck" WHERE "componentId" IS NOT NULL
ON CONFLICT DO NOTHING;

UPDATE "StatusCheck" AS c SET "name" = s."name"
FROM "StatusComponent" AS s
WHERE c."componentId" = s."id" AND c."name" = '';

-- A monitor that is down right now already has an open outage.
INSERT INTO "MonitorOutage" ("id", "checkId", "startedAt", "error")
SELECT gen_random_uuid(), c."id", c."alertedDownAt", c."lastError"
FROM "StatusCheck" AS c
WHERE NOT EXISTS (SELECT 1 FROM "MonitorOutage" AS o WHERE o."checkId" = c."id")
  AND c."alertedDownAt" IS NOT NULL;
