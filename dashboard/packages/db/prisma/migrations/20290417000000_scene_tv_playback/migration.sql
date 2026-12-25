-- Scenes turned on and off by TV playback. Additive only.
CREATE TABLE IF NOT EXISTS "PlaceSceneTv" (
    "id" UUID NOT NULL,
    "installedAppId" UUID NOT NULL,
    "automationId" UUID NOT NULL,
    "deviceId" UUID NOT NULL,
    "apps" TEXT[],
    "userId" UUID NOT NULL,
    "playing" BOOLEAN,
    "started" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "PlaceSceneTv_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PlaceSceneTv_automationId_key" ON "PlaceSceneTv"("automationId");
CREATE INDEX IF NOT EXISTS "PlaceSceneTv_installedAppId_idx" ON "PlaceSceneTv"("installedAppId");
