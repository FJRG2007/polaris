-- Changes waiting for a second administrator. Safe to run twice.
CREATE TABLE IF NOT EXISTS "HeldChange" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "input" TEXT NOT NULL,
    "before" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "requestedById" UUID NOT NULL,
    "targetUserId" UUID,
    "targetLabel" TEXT,
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "error" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HeldChange_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "HeldChange_status_createdAt_idx" ON "HeldChange"("status", "createdAt");
CREATE INDEX IF NOT EXISTS "HeldChange_requestedById_status_idx" ON "HeldChange"("requestedById", "status");
CREATE INDEX IF NOT EXISTS "HeldChange_createdAt_idx" ON "HeldChange"("createdAt");

DO $$ BEGIN
    ALTER TABLE "HeldChange" ADD CONSTRAINT "HeldChange_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
