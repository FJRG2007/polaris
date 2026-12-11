-- CreateTable
CREATE TABLE IF NOT EXISTS "ModelMarketPick" (
    "id" UUID NOT NULL,
    "ownerKey" TEXT NOT NULL,
    "userId" UUID,
    "orgId" UUID,
    "entryId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "addedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ModelMarketPick_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ModelMarketPick_ownerKey_entryId_key" ON "ModelMarketPick"("ownerKey", "entryId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ModelMarketPick_ownerKey_idx" ON "ModelMarketPick"("ownerKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ModelMarketPick_userId_idx" ON "ModelMarketPick"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ModelMarketPick_orgId_idx" ON "ModelMarketPick"("orgId");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "ModelMarketPick" ADD CONSTRAINT "ModelMarketPick_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "ModelMarketPick" ADD CONSTRAINT "ModelMarketPick_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
