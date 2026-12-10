-- CreateTable
CREATE TABLE IF NOT EXISTS "TransferRequest" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "resourceId" UUID NOT NULL,
    "resourceName" TEXT NOT NULL,
    "fromUserId" UUID NOT NULL,
    "fromOrgId" UUID,
    "toUserId" UUID NOT NULL,
    "newName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TransferRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "TransferRequest_kind_resourceId_key" ON "TransferRequest"("kind", "resourceId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TransferRequest_toUserId_expiresAt_idx" ON "TransferRequest"("toUserId", "expiresAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TransferRequest_fromUserId_idx" ON "TransferRequest"("fromUserId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "TransferRequest_expiresAt_idx" ON "TransferRequest"("expiresAt");
