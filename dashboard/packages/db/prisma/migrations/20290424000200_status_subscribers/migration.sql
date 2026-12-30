-- Status page subscribers, the announcements waiting to reach them, and the
-- maintenance marks that say what was already announced. Additive only.
ALTER TABLE "StatusPage" ADD COLUMN IF NOT EXISTS "subscribersEnabled" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "StatusMaintenance" ADD COLUMN IF NOT EXISTS "notify" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "StatusMaintenance" ADD COLUMN IF NOT EXISTS "startNotifiedAt" TIMESTAMP(3);
ALTER TABLE "StatusMaintenance" ADD COLUMN IF NOT EXISTS "endNotifiedAt" TIMESTAMP(3);

-- Windows that already began or ended are not announced after the fact.
UPDATE "StatusMaintenance" SET "startNotifiedAt" = CURRENT_TIMESTAMP WHERE "startsAt" <= CURRENT_TIMESTAMP;
UPDATE "StatusMaintenance" SET "endNotifiedAt" = CURRENT_TIMESTAMP WHERE "endsAt" <= CURRENT_TIMESTAMP;

CREATE INDEX IF NOT EXISTS "StatusMaintenance_startNotifiedAt_startsAt_idx" ON "StatusMaintenance"("startNotifiedAt", "startsAt");
CREATE INDEX IF NOT EXISTS "StatusMaintenance_endNotifiedAt_endsAt_idx" ON "StatusMaintenance"("endNotifiedAt", "endsAt");

CREATE TABLE IF NOT EXISTS "StatusSubscriber" (
    "id" UUID NOT NULL,
    "pageId" UUID NOT NULL,
    "channel" TEXT NOT NULL,
    "destination" TEXT NOT NULL,
    "userId" UUID,
    "componentIds" UUID[],
    "token" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en-US',
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatusSubscriber_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "StatusNotice" (
    "id" UUID NOT NULL,
    "pageId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL DEFAULT '',
    "componentIds" UUID[],
    "cursor" UUID,
    "leaseUntil" TIMESTAMP(3),
    "doneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StatusNotice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "StatusSubscriber_token_key" ON "StatusSubscriber"("token");
CREATE UNIQUE INDEX IF NOT EXISTS "StatusSubscriber_pageId_channel_destination_key" ON "StatusSubscriber"("pageId", "channel", "destination");
CREATE INDEX IF NOT EXISTS "StatusSubscriber_pageId_id_idx" ON "StatusSubscriber"("pageId", "id");
CREATE INDEX IF NOT EXISTS "StatusSubscriber_userId_idx" ON "StatusSubscriber"("userId");
CREATE INDEX IF NOT EXISTS "StatusSubscriber_verifiedAt_createdAt_idx" ON "StatusSubscriber"("verifiedAt", "createdAt");
CREATE INDEX IF NOT EXISTS "StatusNotice_doneAt_createdAt_idx" ON "StatusNotice"("doneAt", "createdAt");
CREATE INDEX IF NOT EXISTS "StatusNotice_pageId_createdAt_idx" ON "StatusNotice"("pageId", "createdAt");

ALTER TABLE "StatusSubscriber" ADD CONSTRAINT "StatusSubscriber_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "StatusPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StatusSubscriber" ADD CONSTRAINT "StatusSubscriber_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StatusNotice" ADD CONSTRAINT "StatusNotice_pageId_fkey" FOREIGN KEY ("pageId") REFERENCES "StatusPage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
