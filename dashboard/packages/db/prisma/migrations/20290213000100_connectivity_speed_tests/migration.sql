-- The line's speed tests. Additive: one new table and its index, nothing
-- existing is touched.
-- CreateTable
CREATE TABLE IF NOT EXISTS "ConnectivitySpeedTest" (
    "id" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "manual" BOOLEAN NOT NULL DEFAULT false,
    "downMbps" DOUBLE PRECISION,
    "upMbps" DOUBLE PRECISION,
    "idleLatencyMs" DOUBLE PRECISION,
    "loadedLatencyMs" DOUBLE PRECISION,
    "bytes" BIGINT NOT NULL DEFAULT 0,
    "target" TEXT NOT NULL,
    "error" TEXT,

    CONSTRAINT "ConnectivitySpeedTest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ConnectivitySpeedTest_at_idx" ON "ConnectivitySpeedTest"("at");
