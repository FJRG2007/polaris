-- CreateTable
CREATE TABLE IF NOT EXISTS "PolarCheck" (
    "id" UUID NOT NULL,
    "level" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL DEFAULT '',
    "name" TEXT NOT NULL,
    "mode" TEXT NOT NULL,
    "phases" TEXT[],
    "timeoutMs" INTEGER NOT NULL,
    "onFailure" TEXT NOT NULL,
    "includePerson" BOOLEAN NOT NULL DEFAULT false,
    "teams" TEXT[],
    "host" TEXT NOT NULL,
    "headerNames" TEXT[],
    "encrypted" BYTEA NOT NULL,
    "nonce" BYTEA NOT NULL,
    "keyId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolarCheck_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PolarCheckEvent" (
    "id" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkId" UUID NOT NULL,
    "checkName" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "userId" UUID,
    "phase" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "surface" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "ms" INTEGER NOT NULL,
    "watching" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "PolarCheckEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "PolarCheckWithheld" (
    "userId" UUID NOT NULL,
    "digest" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PolarCheckWithheld_pkey" PRIMARY KEY ("userId","digest")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PolarCheck_level_ownerId_idx" ON "PolarCheck"("level", "ownerId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PolarCheckEvent_level_ownerId_at_id_idx" ON "PolarCheckEvent"("level", "ownerId", "at", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PolarCheckEvent_checkId_at_idx" ON "PolarCheckEvent"("checkId", "at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PolarCheckEvent_userId_idx" ON "PolarCheckEvent"("userId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PolarCheckEvent_at_idx" ON "PolarCheckEvent"("at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PolarCheckWithheld_userId_at_idx" ON "PolarCheckWithheld"("userId", "at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PolarCheckWithheld_at_idx" ON "PolarCheckWithheld"("at");

-- AddForeignKey
ALTER TABLE "PolarCheckEvent" DROP CONSTRAINT IF EXISTS "PolarCheckEvent_userId_fkey";
ALTER TABLE "PolarCheckEvent" ADD CONSTRAINT "PolarCheckEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PolarCheckWithheld" DROP CONSTRAINT IF EXISTS "PolarCheckWithheld_userId_fkey";
ALTER TABLE "PolarCheckWithheld" ADD CONSTRAINT "PolarCheckWithheld_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
