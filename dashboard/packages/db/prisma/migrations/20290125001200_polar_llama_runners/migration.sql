-- llama.cpp beside Ollama on Polar's model servers: which engine runs each
-- model, and the `llama-server` started for each model llama.cpp has loaded.
--
-- Additive and rerunnable: a column with a default and a new table, created
-- only when missing. Every model set up before this keeps answering through
-- Ollama, which is what the default says.
ALTER TABLE "PolarServerModelSetting" ADD COLUMN IF NOT EXISTS "engine" TEXT NOT NULL DEFAULT 'ollama';

CREATE TABLE IF NOT EXISTS "PolarLlamaRunner" (
    "id" UUID NOT NULL,
    "engineId" UUID NOT NULL,
    "tag" TEXT NOT NULL,
    "draftTag" TEXT,
    "port" INTEGER NOT NULL,
    "image" TEXT NOT NULL,
    "args" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'starting',
    "code" TEXT,
    "onDemand" BOOLEAN NOT NULL DEFAULT false,
    "startedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolarLlamaRunner_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PolarLlamaRunner_engineId_tag_key" ON "PolarLlamaRunner"("engineId", "tag");
CREATE INDEX IF NOT EXISTS "PolarLlamaRunner_engineId_idx" ON "PolarLlamaRunner"("engineId");
