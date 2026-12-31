-- CreateTable
CREATE TABLE IF NOT EXISTS "PolarWorkbench" (
    "userId" UUID NOT NULL,
    "layout" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolarWorkbench_pkey" PRIMARY KEY ("userId")
);

-- AddForeignKey
ALTER TABLE "PolarWorkbench" DROP CONSTRAINT IF EXISTS "PolarWorkbench_userId_fkey";
ALTER TABLE "PolarWorkbench" ADD CONSTRAINT "PolarWorkbench_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
