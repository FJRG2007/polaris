-- A place for apps to keep values and files. Safe to run twice.
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "appStore" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Environment" ADD COLUMN IF NOT EXISTS "storeKeyVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Environment" ADD COLUMN IF NOT EXISTS "storeKeyRotatedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "AppStoreEntry" (
    "environmentId" UUID NOT NULL,
    "key" TEXT COLLATE "C" NOT NULL,
    "value" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AppStoreEntry_pkey" PRIMARY KEY ("environmentId", "key")
);
CREATE INDEX IF NOT EXISTS "AppStoreEntry_expiresAt_idx" ON "AppStoreEntry"("expiresAt");

CREATE TABLE IF NOT EXISTS "AppStoreFile" (
    "id" UUID NOT NULL,
    "environmentId" UUID,
    "name" TEXT COLLATE "C" NOT NULL,
    "size" BIGINT NOT NULL,
    "contentType" TEXT NOT NULL,
    "public" BOOLEAN NOT NULL DEFAULT false,
    "connectionId" UUID,
    "path" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "AppStoreFile_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AppStoreFile_environmentId_name_key" ON "AppStoreFile"("environmentId", "name");
CREATE INDEX IF NOT EXISTS "AppStoreFile_connectionId_path_idx" ON "AppStoreFile"("connectionId", "path");

DO $$ BEGIN
    ALTER TABLE "AppStoreEntry" ADD CONSTRAINT "AppStoreEntry_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "Environment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "AppStoreFile" ADD CONSTRAINT "AppStoreFile_environmentId_fkey" FOREIGN KEY ("environmentId") REFERENCES "Environment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
