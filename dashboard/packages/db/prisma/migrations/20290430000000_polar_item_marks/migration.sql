-- What a person marked on a Polar chat or Code session: unread, snoozed, set aside.
CREATE TABLE IF NOT EXISTS "PolarItemMark" (
    "userId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "unread" BOOLEAN NOT NULL DEFAULT false,
    "snoozedUntil" TIMESTAMP(3),
    "asideAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PolarItemMark_pkey" PRIMARY KEY ("userId", "kind", "itemId")
);
CREATE INDEX IF NOT EXISTS "PolarItemMark_userId_updatedAt_idx" ON "PolarItemMark" ("userId", "updatedAt");
ALTER TABLE "PolarItemMark" DROP CONSTRAINT IF EXISTS "PolarItemMark_userId_fkey";
ALTER TABLE "PolarItemMark" ADD CONSTRAINT "PolarItemMark_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
