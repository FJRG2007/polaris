-- What the Runners outage watch keeps across a restart, and the runner label
-- Polaris wrote into a repository.
CREATE TABLE IF NOT EXISTS "RunnerCiState" (
    "repoKey" TEXT NOT NULL,
    "level" TEXT NOT NULL DEFAULT 'ok',
    "since" TIMESTAMP(3),
    "against" INTEGER NOT NULL DEFAULT 0,
    "toward" TEXT NOT NULL DEFAULT 'ok',
    "decideLabel" TEXT,

    CONSTRAINT "RunnerCiState_pkey" PRIMARY KEY ("repoKey")
);
