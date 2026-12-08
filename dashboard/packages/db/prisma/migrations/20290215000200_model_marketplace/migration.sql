-- CreateTable
CREATE TABLE IF NOT EXISTS "ModelMarketEntry" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "modelId" TEXT NOT NULL,
    "maker" TEXT NOT NULL DEFAULT '',
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "inputs" TEXT NOT NULL DEFAULT '',
    "outputs" TEXT NOT NULL DEFAULT '',
    "kind" TEXT NOT NULL DEFAULT 'text',
    "contextTokens" INTEGER,
    "priceIn" DOUBLE PRECISION,
    "priceOut" DOUBLE PRECISION,
    "tokensPerSec" DOUBLE PRECISION,
    "speedSource" TEXT NOT NULL DEFAULT '',
    "openWeights" BOOLEAN NOT NULL DEFAULT false,
    "uncensored" BOOLEAN NOT NULL DEFAULT false,
    "license" TEXT NOT NULL DEFAULT '',
    "tags" TEXT NOT NULL DEFAULT '',
    "score" DOUBLE PRECISION,
    "scoreSource" TEXT NOT NULL DEFAULT '',
    "hosts" TEXT NOT NULL DEFAULT '',
    "downloads" INTEGER NOT NULL DEFAULT 0,
    "releasedAt" TIMESTAMP(3),
    "seenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ModelMarketEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "MarketIndexState" (
    "id" TEXT NOT NULL,
    "etag" TEXT,
    "refreshedAt" TIMESTAMP(3),
    "models" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketIndexState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_kind_releasedAt_id_idx" ON "ModelMarketEntry"("kind", "releasedAt" DESC, "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_source_seenAt_idx" ON "ModelMarketEntry"("source", "seenAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_openWeights_kind_idx" ON "ModelMarketEntry"("openWeights", "kind");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ModelMarketEntry_maker_idx" ON "ModelMarketEntry"("maker");
