-- How far an organization lets what it owns be shared beyond its roster.
-- Additive: every existing organization is on "anyone", which blocks nothing.
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "externalSharing" TEXT NOT NULL DEFAULT 'anyone';

-- What a Drive rule still gives after its end date, when an accepted invitation
-- joined grants that end on different days. Null, as every existing rule is, is
-- nothing. The index holds only the rules that owe something.
ALTER TABLE "DriveAcl" ADD COLUMN IF NOT EXISTS "later" TEXT;

CREATE INDEX IF NOT EXISTS "DriveAcl_later_due_idx" ON "DriveAcl"("expiresAt", "id") WHERE "later" IS NOT NULL;

-- A share to an address that may have no account yet, claimed by opening the
-- invitation's page while signed in with that address verified.
CREATE TABLE IF NOT EXISTS "DriveInvite" (
    "id" UUID NOT NULL,
    "connectionId" UUID NOT NULL,
    "path" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL,
    "actions" TEXT NOT NULL,
    "note" TEXT,
    "expiresAt" TIMESTAMP(3),
    "lapsesAt" TIMESTAMP(3) NOT NULL,
    "createdById" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMP(3),
    "claimedById" UUID,

    CONSTRAINT "DriveInvite_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "DriveInvite_connectionId_path_email_key" ON "DriveInvite"("connectionId", "path", "email");

CREATE INDEX IF NOT EXISTS "DriveInvite_email_idx" ON "DriveInvite"("email");

CREATE INDEX IF NOT EXISTS "DriveInvite_lapsesAt_idx" ON "DriveInvite"("lapsesAt");

CREATE INDEX IF NOT EXISTS "DriveInvite_claimedAt_idx" ON "DriveInvite"("claimedAt");

DO $$
BEGIN
    ALTER TABLE "DriveInvite" ADD CONSTRAINT "DriveInvite_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "StorageConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
