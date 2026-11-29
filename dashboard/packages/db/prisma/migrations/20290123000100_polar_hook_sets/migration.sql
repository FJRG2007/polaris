-- Polar's user hooks: one row per person and scope (their account, a
-- repository, or a Polar project), holding the hooks in Claude Code's shape.
--
-- Additive and rerunnable: a new table, created only when missing. A person
-- without a row has no hooks, which is how every account starts.
CREATE TABLE IF NOT EXISTS "PolarHookSet" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "target" TEXT NOT NULL DEFAULT '',
    "hooks" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PolarHookSet_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PolarHookSet_ownerId_scope_target_key" ON "PolarHookSet"("ownerId", "scope", "target");

ALTER TABLE "PolarHookSet" DROP CONSTRAINT IF EXISTS "PolarHookSet_ownerId_fkey";
ALTER TABLE "PolarHookSet" ADD CONSTRAINT "PolarHookSet_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
