-- CreateTable
CREATE TABLE IF NOT EXISTS "ResourceScope" (
    "id" UUID NOT NULL,
    "principalType" TEXT NOT NULL,
    "principalId" UUID NOT NULL,
    "app" TEXT NOT NULL,
    "entries" TEXT NOT NULL,
    "updatedById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ResourceScope_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ResourceScope_principalType_principalId_app_key" ON "ResourceScope"("principalType", "principalId", "app");
