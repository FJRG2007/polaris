-- Polar's local models to LM Studio's standard: a model's settings on a model
-- server, Hugging Face downloads that survive a restart, and each person's
-- inference presets and which model answers them with which.
--
-- Additive and rerunnable: new tables, created only when missing. A model with
-- no settings row answers with its server's defaults, a person with no preset
-- with the model's, which is how every install starts.
CREATE TABLE IF NOT EXISTS "PolarServerModelSetting" (
    "id" UUID NOT NULL,
    "engineId" UUID NOT NULL,
    "tag" TEXT NOT NULL,
    "offered" BOOLEAN NOT NULL DEFAULT true,
    "loadOnDemand" BOOLEAN NOT NULL DEFAULT true,
    "idleMinutes" INTEGER NOT NULL DEFAULT 0,
    "load" JSONB NOT NULL DEFAULT '{}',
    "inference" JSONB NOT NULL DEFAULT '{}',
    "systemPrompt" TEXT NOT NULL DEFAULT '',
    "profileTag" TEXT,
    "appliedAt" TIMESTAMP(3),
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolarServerModelSetting_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PolarServerModelSetting_engineId_tag_key" ON "PolarServerModelSetting"("engineId", "tag");

CREATE TABLE IF NOT EXISTS "PolarModelDownload" (
    "id" UUID NOT NULL,
    "engineId" UUID NOT NULL,
    "ref" TEXT NOT NULL,
    "repo" TEXT NOT NULL,
    "quant" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "sha256" TEXT,
    "phase" TEXT NOT NULL DEFAULT 'queued',
    "receivedBytes" BIGINT NOT NULL DEFAULT 0,
    "code" TEXT,
    "startedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolarModelDownload_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PolarModelDownload_engineId_ref_key" ON "PolarModelDownload"("engineId", "ref");
CREATE INDEX IF NOT EXISTS "PolarModelDownload_engineId_updatedAt_idx" ON "PolarModelDownload"("engineId", "updatedAt");

CREATE TABLE IF NOT EXISTS "PolarModelPreset" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "inference" JSONB NOT NULL DEFAULT '{}',
    "systemPrompt" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolarModelPreset_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PolarModelPreset_ownerId_name_key" ON "PolarModelPreset"("ownerId", "name");

ALTER TABLE "PolarModelPreset" DROP CONSTRAINT IF EXISTS "PolarModelPreset_ownerId_fkey";
ALTER TABLE "PolarModelPreset" ADD CONSTRAINT "PolarModelPreset_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "PolarModelPresetPick" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "modelKey" TEXT NOT NULL,
    "presetId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolarModelPresetPick_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PolarModelPresetPick_ownerId_modelKey_key" ON "PolarModelPresetPick"("ownerId", "modelKey");
CREATE INDEX IF NOT EXISTS "PolarModelPresetPick_presetId_idx" ON "PolarModelPresetPick"("presetId");

ALTER TABLE "PolarModelPresetPick" DROP CONSTRAINT IF EXISTS "PolarModelPresetPick_ownerId_fkey";
ALTER TABLE "PolarModelPresetPick" ADD CONSTRAINT "PolarModelPresetPick_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PolarModelPresetPick" DROP CONSTRAINT IF EXISTS "PolarModelPresetPick_presetId_fkey";
ALTER TABLE "PolarModelPresetPick" ADD CONSTRAINT "PolarModelPresetPick_presetId_fkey" FOREIGN KEY ("presetId") REFERENCES "PolarModelPreset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
