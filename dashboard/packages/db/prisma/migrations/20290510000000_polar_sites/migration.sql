-- Pages Polar writes and publishes. Additive and safe to run again.
CREATE TABLE IF NOT EXISTS "PolarSite" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "audience" TEXT NOT NULL DEFAULT 'private',
    "remixable" BOOLEAN NOT NULL DEFAULT false,
    "latestVersion" INTEGER NOT NULL DEFAULT 1,
    "publishedVersion" INTEGER,
    "publishedAt" TIMESTAMP(3),
    "remixOfId" UUID,
    "visits" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PolarSite_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PolarSite_slug_key" ON "PolarSite"("slug");
CREATE INDEX IF NOT EXISTS "PolarSite_ownerId_updatedAt_idx" ON "PolarSite"("ownerId", "updatedAt");

CREATE TABLE IF NOT EXISTS "PolarSiteVersion" (
    "id" UUID NOT NULL,
    "siteId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "html" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PolarSiteVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "PolarSiteVersion_siteId_version_key" ON "PolarSiteVersion"("siteId", "version");

CREATE TABLE IF NOT EXISTS "PolarSitePerson" (
    "siteId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    CONSTRAINT "PolarSitePerson_pkey" PRIMARY KEY ("siteId", "userId")
);
CREATE INDEX IF NOT EXISTS "PolarSitePerson_userId_idx" ON "PolarSitePerson"("userId");

CREATE TABLE IF NOT EXISTS "PolarSiteDay" (
    "siteId" UUID NOT NULL,
    "day" DATE NOT NULL,
    "visits" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "PolarSiteDay_pkey" PRIMARY KEY ("siteId", "day")
);

DO $$ BEGIN
    ALTER TABLE "PolarSiteVersion" ADD CONSTRAINT "PolarSiteVersion_siteId_fkey"
        FOREIGN KEY ("siteId") REFERENCES "PolarSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "PolarSitePerson" ADD CONSTRAINT "PolarSitePerson_siteId_fkey"
        FOREIGN KEY ("siteId") REFERENCES "PolarSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "PolarSiteDay" ADD CONSTRAINT "PolarSiteDay_siteId_fkey"
        FOREIGN KEY ("siteId") REFERENCES "PolarSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "PolarSite" ADD CONSTRAINT "PolarSite_ownerId_fkey"
        FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
