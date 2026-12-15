-- Polar's permission mode and auto-approved kinds of step, per person, and the
-- sites each person trusts or blocks. Additive: a person with no row or a null
-- mode reads "auto": only risky steps ask.
ALTER TABLE "PolarPreference" ADD COLUMN IF NOT EXISTS "permissionMode" TEXT;
ALTER TABLE "PolarPreference" ADD COLUMN IF NOT EXISTS "autoApprove" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

CREATE TABLE IF NOT EXISTS "PolarDomainRule" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "pattern" TEXT NOT NULL,
    "effect" TEXT NOT NULL DEFAULT 'allow',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PolarDomainRule_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PolarDomainRule_ownerId_pattern_key" ON "PolarDomainRule"("ownerId", "pattern");
DO $$ BEGIN
    ALTER TABLE "PolarDomainRule" ADD CONSTRAINT "PolarDomainRule_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
