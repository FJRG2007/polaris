-- A guest of the captive portal can be an account of this Polaris, and an access
-- can have no end. Additive: both columns keep every existing row as it was.
ALTER TABLE "RouterPortalGuest" ADD COLUMN IF NOT EXISTS "userId" UUID;
ALTER TABLE "RouterPortalGuest" ALTER COLUMN "expiresAt" DROP NOT NULL;
CREATE INDEX IF NOT EXISTS "RouterPortalGuest_userId_idx" ON "RouterPortalGuest"("userId");
