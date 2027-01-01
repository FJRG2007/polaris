-- Feature flags a project's apps read while they run.
CREATE TABLE IF NOT EXISTS "AppFlag" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "clientVisible" BOOLEAN NOT NULL DEFAULT false,
    "definition" TEXT NOT NULL,
    "salt" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "lastReadAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AppFlag_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AppFlag_projectId_key_key" ON "AppFlag"("projectId", "key");

DO $$ BEGIN
    ALTER TABLE "AppFlag" ADD CONSTRAINT "AppFlag_projectId_fkey"
        FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "Environment" ADD COLUMN IF NOT EXISTS "flagKeyVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Environment" ADD COLUMN IF NOT EXISTS "flagKeyRotatedAt" TIMESTAMP(3);
