-- The history behind a database's Activity charts, and which databases are read.
-- Written to be run twice: every statement is conditional.

CREATE TABLE IF NOT EXISTS "DatabaseSample" (
    "subject" TEXT NOT NULL,
    "resolution" TEXT NOT NULL,
    "ts" TIMESTAMP(3) NOT NULL,
    "values" JSONB NOT NULL,

    CONSTRAINT "DatabaseSample_pkey" PRIMARY KEY ("subject","resolution","ts")
);

CREATE INDEX IF NOT EXISTS "DatabaseSample_resolution_ts_idx" ON "DatabaseSample"("resolution", "ts");

CREATE TABLE IF NOT EXISTS "DatabaseWatch" (
    "subject" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "lastViewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSampledAt" TIMESTAMP(3),
    "failures" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "DatabaseWatch_pkey" PRIMARY KEY ("subject")
);

CREATE INDEX IF NOT EXISTS "DatabaseWatch_lastViewedAt_idx" ON "DatabaseWatch"("lastViewedAt");
