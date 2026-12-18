-- CreateTable
CREATE TABLE IF NOT EXISTS "StarlinkEvent" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "cause" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "durationMs" INTEGER NOT NULL DEFAULT 0,
    "didSwitch" BOOLEAN NOT NULL DEFAULT false,
    "dishKey" TEXT NOT NULL,

    CONSTRAINT "StarlinkEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "StarlinkEvent_dishKey_key" ON "StarlinkEvent"("dishKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "StarlinkEvent_startedAt_idx" ON "StarlinkEvent"("startedAt");
