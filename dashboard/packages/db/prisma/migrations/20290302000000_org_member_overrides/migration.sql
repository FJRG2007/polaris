-- Per-member permission overrides on top of an organization role, and suspending
-- a member without taking them off the roster. Additive: no existing row changes,
-- and a membership with no override and no suspension resolves exactly as before.
-- To reverse: drop the "OrgMemberPermission" table, then the four columns.
ALTER TABLE "OrganizationMember" ADD COLUMN IF NOT EXISTS "suspendedAt" TIMESTAMP(3);
ALTER TABLE "OrganizationMember" ADD COLUMN IF NOT EXISTS "suspendedById" UUID;
ALTER TABLE "OrganizationMember" ADD COLUMN IF NOT EXISTS "suspendedRole" TEXT;
ALTER TABLE "OrganizationMember" ADD COLUMN IF NOT EXISTS "suspendedTeams" TEXT;

CREATE TABLE IF NOT EXISTS "OrgMemberPermission" (
    "id" UUID NOT NULL,
    "memberId" UUID NOT NULL,
    "permission" TEXT NOT NULL,
    "effect" TEXT NOT NULL,
    "setById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrgMemberPermission_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "OrgMemberPermission_memberId_permission_key"
    ON "OrgMemberPermission"("memberId", "permission");

DO $$ BEGIN
    ALTER TABLE "OrgMemberPermission" ADD CONSTRAINT "OrgMemberPermission_memberId_fkey"
        FOREIGN KEY ("memberId") REFERENCES "OrganizationMember"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
