-- What a service's pages load from other sites.
CREATE TABLE IF NOT EXISTS "PageLoad" (
    "id" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "host" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "page" TEXT NOT NULL,
    "visitors" INTEGER NOT NULL DEFAULT 1,
    "firstSeenAt" TIMESTAMP(3) NOT NULL,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "knownAt" TIMESTAMP(3),
    "toldAt" TIMESTAMP(3),

    CONSTRAINT "PageLoad_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "PageLoad_applicationId_host_kind_url_key" ON "PageLoad"("applicationId", "host", "kind", "url");
CREATE INDEX IF NOT EXISTS "PageLoad_lastSeenAt_idx" ON "PageLoad"("lastSeenAt");

DO $$ BEGIN
    ALTER TABLE "PageLoad" ADD CONSTRAINT "PageLoad_applicationId_fkey"
        FOREIGN KEY ("applicationId") REFERENCES "Application"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
