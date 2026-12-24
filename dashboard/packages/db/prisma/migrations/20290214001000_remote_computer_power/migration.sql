-- Remote desktops can switch a cloud computer on when someone connects and
-- off once nobody is connected. Additive: one new table, linked one-to-one to
-- a computer and removed with it. No existing row changes; a computer without
-- a row behaves exactly as before.
-- CreateTable
CREATE TABLE IF NOT EXISTS "RemoteComputerPower" (
    "id" UUID NOT NULL,
    "computerId" UUID NOT NULL,
    "providerApp" TEXT NOT NULL,
    "accountId" UUID NOT NULL,
    "region" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "linkedById" UUID NOT NULL,
    "stopWhenIdle" BOOLEAN NOT NULL DEFAULT false,
    "idleMinutes" INTEGER NOT NULL DEFAULT 15,
    "stopDueAt" TIMESTAMP(3),
    "claimedUntil" TIMESTAMP(3),
    "lastState" TEXT,
    "lastAddress" TEXT,
    "lastCheckedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RemoteComputerPower_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "RemoteComputerPower_computerId_key" ON "RemoteComputerPower"("computerId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "RemoteComputerPower_stopDueAt_idx" ON "RemoteComputerPower"("stopDueAt");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "RemoteComputerPower" ADD CONSTRAINT "RemoteComputerPower_computerId_fkey" FOREIGN KEY ("computerId") REFERENCES "RemoteComputer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
