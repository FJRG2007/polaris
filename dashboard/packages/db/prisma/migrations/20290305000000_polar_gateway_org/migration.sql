-- Gateway keys, URL tokens and client profiles can belong to an organization.
--
-- Null is the person's own, which is every row that exists when this runs:
-- nothing is backfilled and every existing key, token and profile keeps working
-- exactly as before. A key or token made on an organization's shelf carries the
-- organization, and is refused once its maker is no longer on the roster.
--
-- The key's column is not a foreign key on purpose: a key whose organization is
-- deleted keeps the id and is refused, instead of having it cleared and turning
-- into a personal key. Tokens and profiles go with the organization.

ALTER TABLE "PolarGatewayKey" ADD COLUMN IF NOT EXISTS "orgId" UUID;
ALTER TABLE "PolarGatewayProfile" ADD COLUMN IF NOT EXISTS "orgId" UUID;
ALTER TABLE "PolarGatewayToken" ADD COLUMN IF NOT EXISTS "orgId" UUID;

CREATE INDEX IF NOT EXISTS "PolarGatewayKey_orgId_idx" ON "PolarGatewayKey"("orgId");
CREATE INDEX IF NOT EXISTS "PolarGatewayProfile_orgId_idx" ON "PolarGatewayProfile"("orgId");
CREATE INDEX IF NOT EXISTS "PolarGatewayToken_orgId_idx" ON "PolarGatewayToken"("orgId");

ALTER TABLE "PolarGatewayProfile" DROP CONSTRAINT IF EXISTS "PolarGatewayProfile_orgId_fkey";
ALTER TABLE "PolarGatewayProfile" ADD CONSTRAINT "PolarGatewayProfile_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PolarGatewayToken" DROP CONSTRAINT IF EXISTS "PolarGatewayToken_orgId_fkey";
ALTER TABLE "PolarGatewayToken" ADD CONSTRAINT "PolarGatewayToken_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
