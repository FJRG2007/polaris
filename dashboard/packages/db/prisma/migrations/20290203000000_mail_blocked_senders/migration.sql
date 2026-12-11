-- Blocked senders get a table of their own instead of one filter each: filters
-- are capped per mailbox and walked on every arrival. Additive: a new table,
-- nothing existing changes. Blocks saved as filters are moved over by the app
-- the next time their Blocked screen opens. Written to be rerunnable.
--
-- The value, domain and name columns are compared byte for byte ("C"
-- collation), which is what lets a prefix search (`LIKE 'abc%'`) walk their
-- indexes. They only ever hold lowercase text.

-- CreateTable
CREATE TABLE IF NOT EXISTS "MailBlockedSender" (
    "id" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "value" TEXT COLLATE "C" NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'address',
    "domain" TEXT COLLATE "C" NOT NULL DEFAULT '',
    "name" TEXT NOT NULL DEFAULT '',
    "nameKey" TEXT COLLATE "C" NOT NULL DEFAULT '',
    "action" TEXT NOT NULL DEFAULT 'trash',
    "caught" INTEGER NOT NULL DEFAULT 0,
    "lastCaughtAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailBlockedSender_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "MailBlockedSender_accountId_value_key" ON "MailBlockedSender"("accountId", "value");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "MailBlockedSender_accountId_domain_idx" ON "MailBlockedSender"("accountId", "domain");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "MailBlockedSender_accountId_nameKey_idx" ON "MailBlockedSender"("accountId", "nameKey");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "MailBlockedSender_accountId_createdAt_idx" ON "MailBlockedSender"("accountId", "createdAt");

-- AddForeignKey
ALTER TABLE "MailBlockedSender" DROP CONSTRAINT IF EXISTS "MailBlockedSender_accountId_fkey";
ALTER TABLE "MailBlockedSender" ADD CONSTRAINT "MailBlockedSender_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "MailAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
