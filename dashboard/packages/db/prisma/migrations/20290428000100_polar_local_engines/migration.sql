-- The llama.cpp releases Polaris has checked in the registry, which one each model
-- server runs, and what each model measured on it. Additive only.

CREATE TABLE "PolarEngineRelease" (
    "build" TEXT NOT NULL,
    "digests" JSONB NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL,
    "assets" JSONB,
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolarEngineRelease_pkey" PRIMARY KEY ("build")
);

CREATE TABLE "PolarEngineChannel" (
    "engineId" UUID NOT NULL,
    "runtime" TEXT NOT NULL DEFAULT 'llamacpp',
    "policy" TEXT NOT NULL DEFAULT 'auto',
    "build" TEXT,
    "previousBuild" TEXT,
    "badBuilds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "change" TEXT,
    "changedAt" TIMESTAMP(3),

    CONSTRAINT "PolarEngineChannel_pkey" PRIMARY KEY ("engineId", "runtime")
);

CREATE TABLE "PolarEngineBenchmark" (
    "engineId" UUID NOT NULL,
    "tag" TEXT NOT NULL,
    "build" TEXT NOT NULL,
    "tokensPerSecond" DOUBLE PRECISION NOT NULL,
    "ttftMs" INTEGER NOT NULL,
    "memoryBytes" DOUBLE PRECISION,
    "measuredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolarEngineBenchmark_pkey" PRIMARY KEY ("engineId", "tag", "build")
);

-- Which answer a person picked when they compared models, one row per answer.

CREATE TABLE "PolarCompareVote" (
    "userId" UUID NOT NULL,
    "threadId" UUID NOT NULL,
    "model" TEXT NOT NULL,
    "won" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolarCompareVote_pkey" PRIMARY KEY ("userId", "threadId")
);

CREATE INDEX "PolarCompareVote_userId_createdAt_idx" ON "PolarCompareVote"("userId", "createdAt");

-- Who may use one model of a model server. No row: whoever may use server models.
CREATE TABLE "PolarModelAccess" (
    "engineId" UUID NOT NULL,
    "tag" TEXT NOT NULL,
    "principalType" TEXT NOT NULL,
    "principalId" UUID NOT NULL,

    CONSTRAINT "PolarModelAccess_pkey" PRIMARY KEY ("engineId", "tag", "principalType", "principalId")
);

CREATE INDEX "PolarModelAccess_principalType_principalId_idx" ON "PolarModelAccess"("principalType", "principalId");
