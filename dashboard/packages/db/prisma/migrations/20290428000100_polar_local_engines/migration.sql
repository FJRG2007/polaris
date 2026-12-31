-- The llama.cpp releases Polaris has checked in the registry, which one each model
-- server runs, and what each model measured on it. Additive only.

CREATE TABLE "PolarEngineRelease" (
    "build" TEXT NOT NULL,
    "digests" JSONB NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolarEngineRelease_pkey" PRIMARY KEY ("build")
);

CREATE TABLE "PolarEngineChannel" (
    "engineId" UUID NOT NULL,
    "policy" TEXT NOT NULL DEFAULT 'auto',
    "build" TEXT,
    "previousBuild" TEXT,
    "badBuilds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "change" TEXT,
    "changedAt" TIMESTAMP(3),

    CONSTRAINT "PolarEngineChannel_pkey" PRIMARY KEY ("engineId")
);

CREATE TABLE "PolarEngineBenchmark" (
    "engineId" UUID NOT NULL,
    "tag" TEXT NOT NULL,
    "build" TEXT NOT NULL,
    "tokensPerSecond" DOUBLE PRECISION NOT NULL,
    "ttftMs" INTEGER NOT NULL,
    "measuredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolarEngineBenchmark_pkey" PRIMARY KEY ("engineId", "tag", "build")
);
