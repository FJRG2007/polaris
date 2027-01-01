-- Access given by the groups somebody is in at their identity provider.
ALTER TABLE "SsoProvider" ADD COLUMN IF NOT EXISTS "lastGroups" TEXT;

CREATE TABLE IF NOT EXISTS "SsoGroupRule" (
    "id" UUID NOT NULL,
    "providerId" TEXT NOT NULL,
    "group" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "orgId" UUID,
    "orgRole" TEXT,
    "teamId" UUID,
    "roleId" UUID,

    CONSTRAINT "SsoGroupRule_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "SsoGroupRule_providerId_position_idx" ON "SsoGroupRule"("providerId", "position");
CREATE INDEX IF NOT EXISTS "SsoGroupRule_orgId_idx" ON "SsoGroupRule"("orgId");
CREATE INDEX IF NOT EXISTS "SsoGroupRule_teamId_idx" ON "SsoGroupRule"("teamId");
CREATE INDEX IF NOT EXISTS "SsoGroupRule_roleId_idx" ON "SsoGroupRule"("roleId");

CREATE TABLE IF NOT EXISTS "SsoGrant" (
    "id" UUID NOT NULL,
    "providerId" TEXT NOT NULL,
    "userId" UUID NOT NULL,
    "memberId" UUID,
    "teamId" UUID,
    "roleId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SsoGrant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SsoGrant_memberId_key" ON "SsoGrant"("memberId");
CREATE UNIQUE INDEX IF NOT EXISTS "SsoGrant_teamId_userId_key" ON "SsoGrant"("teamId", "userId");
CREATE UNIQUE INDEX IF NOT EXISTS "SsoGrant_userId_roleId_key" ON "SsoGrant"("userId", "roleId");
CREATE INDEX IF NOT EXISTS "SsoGrant_providerId_userId_idx" ON "SsoGrant"("providerId", "userId");

DO $$ BEGIN
    ALTER TABLE "SsoGroupRule" ADD CONSTRAINT "SsoGroupRule_providerId_fkey"
        FOREIGN KEY ("providerId") REFERENCES "SsoProvider"("providerId") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "SsoGroupRule" ADD CONSTRAINT "SsoGroupRule_orgId_fkey"
        FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "SsoGroupRule" ADD CONSTRAINT "SsoGroupRule_teamId_fkey"
        FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "SsoGroupRule" ADD CONSTRAINT "SsoGroupRule_roleId_fkey"
        FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "SsoGrant" ADD CONSTRAINT "SsoGrant_providerId_fkey"
        FOREIGN KEY ("providerId") REFERENCES "SsoProvider"("providerId") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "SsoGrant" ADD CONSTRAINT "SsoGrant_memberId_fkey"
        FOREIGN KEY ("memberId") REFERENCES "OrganizationMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "SsoGrant" ADD CONSTRAINT "SsoGrant_teamId_userId_fkey"
        FOREIGN KEY ("teamId", "userId") REFERENCES "TeamMember"("teamId", "userId") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
    ALTER TABLE "SsoGrant" ADD CONSTRAINT "SsoGrant_userId_roleId_fkey"
        FOREIGN KEY ("userId", "roleId") REFERENCES "UserRole"("userId", "roleId") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
