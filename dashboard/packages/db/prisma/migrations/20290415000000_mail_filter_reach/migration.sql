-- A filter can run on more of its owner's mailboxes than the one it is kept on.
-- Every existing filter keeps running on its own mailbox only.
ALTER TABLE "MailRule" ADD COLUMN IF NOT EXISTS "scope" TEXT NOT NULL DEFAULT 'this';
ALTER TABLE "MailRule" ADD COLUMN IF NOT EXISTS "scopeAccountIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];

-- An arrival looks up the owner's other mailboxes' filters that reach out.
CREATE INDEX IF NOT EXISTS "MailRule_accountId_scope_idx" ON "MailRule"("accountId", "scope");
