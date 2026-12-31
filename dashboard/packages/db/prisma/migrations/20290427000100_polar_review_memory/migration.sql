-- What the reviewer said and what became of it, and what people told it back.
CREATE TABLE IF NOT EXISTS "ReviewFinding" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "repoKey" TEXT NOT NULL,
    "prNumber" INTEGER NOT NULL,
    "path" TEXT NOT NULL,
    "mark" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "severity" TEXT,
    "state" TEXT NOT NULL DEFAULT 'open',
    "reason" TEXT,
    "allowed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    CONSTRAINT "ReviewFinding_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ReviewFinding_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ReviewFinding_ownerId_repoKey_prNumber_path_mark_key" ON "ReviewFinding"("ownerId", "repoKey", "prNumber", "path", "mark");
CREATE INDEX IF NOT EXISTS "ReviewFinding_ownerId_repoKey_state_updatedAt_idx" ON "ReviewFinding"("ownerId", "repoKey", "state", "updatedAt");
CREATE INDEX IF NOT EXISTS "ReviewFinding_ownerId_createdAt_idx" ON "ReviewFinding"("ownerId", "createdAt");

CREATE TABLE IF NOT EXISTS "ReviewGuidance" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "repoKey" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "prNumber" INTEGER NOT NULL,
    "path" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "reply" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "guidance" TEXT,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ReviewGuidance_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ReviewGuidance_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ReviewGuidance_ownerId_repoKey_sourceId_key" ON "ReviewGuidance"("ownerId", "repoKey", "sourceId");
CREATE INDEX IF NOT EXISTS "ReviewGuidance_ownerId_repoKey_state_createdAt_idx" ON "ReviewGuidance"("ownerId", "repoKey", "state", "createdAt");
