-- AlterTable
ALTER TABLE "PolarWorkbench" ADD COLUMN IF NOT EXISTS "revision" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE IF NOT EXISTS "PolarRuleRevision" (
    "scope" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "PolarRuleRevision_pkey" PRIMARY KEY ("scope")
);
