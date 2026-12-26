-- Scenes: an automation offered as a quick action in Places, and what to put
-- back when it is turned off. Additive only.
ALTER TABLE "Automation" ADD COLUMN IF NOT EXISTS "sceneIcon" TEXT;
ALTER TABLE "Automation" ADD COLUMN IF NOT EXISTS "sceneColor" TEXT;

CREATE TABLE IF NOT EXISTS "PlaceSceneActivation" (
    "id" UUID NOT NULL,
    "installedAppId" UUID NOT NULL,
    "automationId" UUID NOT NULL,
    "deviceIds" TEXT[],
    "snapshot" JSONB NOT NULL,
    "activatedById" UUID NOT NULL,
    "activatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlaceSceneActivation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PlaceSceneActivation_automationId_key" ON "PlaceSceneActivation"("automationId");
CREATE INDEX IF NOT EXISTS "PlaceSceneActivation_installedAppId_idx" ON "PlaceSceneActivation"("installedAppId");
