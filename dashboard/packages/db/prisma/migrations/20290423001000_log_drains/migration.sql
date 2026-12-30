-- Where a project's log lines are also sent.
CREATE TABLE IF NOT EXISTS "LogDrain" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "config" TEXT NOT NULL,
    "encryptedToken" BYTEA,
    "tokenNonce" BYTEA,
    "tokenKeyId" TEXT,
    "environmentIds" UUID[],
    "allowPrivate" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "cursor" UUID,
    "sentLines" BIGINT NOT NULL DEFAULT 0,
    "lastSentAt" TIMESTAMP(3),
    "failures" INTEGER NOT NULL DEFAULT 0,
    "retryAt" TIMESTAMP(3),
    "lastError" TEXT,
    "lastStatus" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LogDrain_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "LogDrain_projectId_idx" ON "LogDrain"("projectId");

DO $$ BEGIN
    ALTER TABLE "LogDrain" ADD CONSTRAINT "LogDrain_projectId_fkey"
        FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
