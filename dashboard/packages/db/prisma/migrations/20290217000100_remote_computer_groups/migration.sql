-- CreateTable
CREATE TABLE IF NOT EXISTS "RemoteComputerGroup" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "orgId" UUID,
    "createdById" UUID,
    "parentId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RemoteComputerGroup_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "RemoteComputer" ADD COLUMN IF NOT EXISTS "groupId" UUID;

-- CreateIndex
CREATE INDEX IF NOT EXISTS "RemoteComputerGroup_orgId_name_idx" ON "RemoteComputerGroup"("orgId", "name");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "RemoteComputerGroup_parentId_idx" ON "RemoteComputerGroup"("parentId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "RemoteComputer_groupId_name_idx" ON "RemoteComputer"("groupId", "name");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "RemoteComputerGroup" ADD CONSTRAINT "RemoteComputerGroup_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "RemoteComputerGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "RemoteComputer" ADD CONSTRAINT "RemoteComputer_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "RemoteComputerGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
