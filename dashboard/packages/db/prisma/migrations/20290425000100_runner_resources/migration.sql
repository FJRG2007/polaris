-- Runner pools yield to the server's own workloads. Existing pools get the same
-- defaults as new ones: low priority, waiting while the server is busy, and
-- limits decided from the machine.
ALTER TABLE "RunnerPool" ADD COLUMN "priority" TEXT NOT NULL DEFAULT 'low';
ALTER TABLE "RunnerPool" ADD COLUMN "cpuLimit" INTEGER;
ALTER TABLE "RunnerPool" ADD COLUMN "memoryLimitMb" INTEGER;
ALTER TABLE "RunnerPool" ADD COLUMN "pauseWhenBusy" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "RunnerPool" ADD COLUMN "busyLoadPercent" INTEGER NOT NULL DEFAULT 80;
ALTER TABLE "RunnerPool" ADD COLUMN "busyFreeMemoryPercent" INTEGER NOT NULL DEFAULT 15;
