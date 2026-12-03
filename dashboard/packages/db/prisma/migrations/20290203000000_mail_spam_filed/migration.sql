-- The messages Dymo API's spam check filed into Junk, so one somebody moves
-- back out is never filed again, and nor is its sender.
--
-- A new table and nothing else: no existing row is touched.
--
-- Written so that running it a second time is a no-op.

CREATE TABLE IF NOT EXISTS "MailSpamFiled" (
    "accountId" UUID NOT NULL,
    "messageKey" TEXT NOT NULL,
    "sender" TEXT NOT NULL,
    "returnedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailSpamFiled_pkey" PRIMARY KEY ("accountId", "messageKey")
);

CREATE INDEX IF NOT EXISTS "MailSpamFiled_accountId_sender_idx" ON "MailSpamFiled"("accountId", "sender");
CREATE INDEX IF NOT EXISTS "MailSpamFiled_createdAt_idx" ON "MailSpamFiled"("createdAt");

ALTER TABLE "MailSpamFiled" DROP CONSTRAINT IF EXISTS "MailSpamFiled_accountId_fkey";
ALTER TABLE "MailSpamFiled" ADD CONSTRAINT "MailSpamFiled_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "MailAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
