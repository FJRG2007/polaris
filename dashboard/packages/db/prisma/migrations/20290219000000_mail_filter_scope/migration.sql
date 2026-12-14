-- Mail filters gain a scope: a person's filter applies to all of their mailboxes
-- or to a chosen set, and an organization can keep filters of its own for the
-- organization's mailboxes.
--
-- Additive. Every existing filter keeps applying to exactly the mailbox it
-- applied to: it is scoped to that one mailbox ("selected" with one row in
-- "MailRuleMailbox"), it keeps its "accountId", and its owner is that mailbox's
-- holder. Positions are renumbered per owner in the order the mailboxes were
-- added and then the order each mailbox had, so the order within every mailbox -
-- the only order that ever decided anything - is unchanged.
--
-- To reverse: delete the rows whose "accountId" is null (filters created for
-- several mailboxes or for an organization, which no earlier Polaris can run),
-- then drop "MailRuleMailbox", the three new columns and their indexes, and set
-- "accountId" NOT NULL again.

ALTER TABLE "MailRule" ADD COLUMN IF NOT EXISTS "ownerId" UUID;
ALTER TABLE "MailRule" ADD COLUMN IF NOT EXISTS "orgId" UUID;
ALTER TABLE "MailRule" ADD COLUMN IF NOT EXISTS "scope" TEXT NOT NULL DEFAULT 'selected';
ALTER TABLE "MailRule" ALTER COLUMN "accountId" DROP NOT NULL;

CREATE TABLE IF NOT EXISTS "MailRuleMailbox" (
    "ruleId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    CONSTRAINT "MailRuleMailbox_pkey" PRIMARY KEY ("ruleId", "accountId")
);

CREATE INDEX IF NOT EXISTS "MailRuleMailbox_accountId_idx" ON "MailRuleMailbox"("accountId");
CREATE INDEX IF NOT EXISTS "MailRule_ownerId_position_idx" ON "MailRule"("ownerId", "position");
CREATE INDEX IF NOT EXISTS "MailRule_orgId_position_idx" ON "MailRule"("orgId", "position");

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "MailRule" ADD CONSTRAINT "MailRule_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "MailRule" ADD CONSTRAINT "MailRule_orgId_fkey" FOREIGN KEY ("orgId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "MailRuleMailbox" ADD CONSTRAINT "MailRuleMailbox_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "MailRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- AddForeignKey
DO $$ BEGIN
    ALTER TABLE "MailRuleMailbox" ADD CONSTRAINT "MailRuleMailbox_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "MailAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Backfill: each existing filter is its mailbox holder's, scoped to that
-- mailbox. One statement, and only rows not yet given an owner, so a second run
-- changes nothing.
UPDATE "MailRule" AS r
SET "ownerId" = ordered."userId", "position" = ordered."rank"
FROM (
    SELECT m."id",
           a."userId",
           (ROW_NUMBER() OVER (
               PARTITION BY a."userId"
               ORDER BY a."createdAt", a."id", m."position", m."createdAt", m."id"
           ) - 1)::INTEGER AS "rank"
    FROM "MailRule" AS m
    JOIN "MailAccount" AS a ON a."id" = m."accountId"
    WHERE m."ownerId" IS NULL AND m."orgId" IS NULL
) AS ordered
WHERE r."id" = ordered."id";

INSERT INTO "MailRuleMailbox" ("ruleId", "accountId")
SELECT "id", "accountId" FROM "MailRule"
WHERE "accountId" IS NOT NULL
ON CONFLICT DO NOTHING;

-- A shared filter that is gone leaves no grant behind (the orphan sweep).
-- Data only; a second run finds nothing to delete.
DELETE FROM "AccessGrant" g
WHERE g."subjectType" = 'mail.filter'
  AND g."subjectId"::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND NOT EXISTS (SELECT 1 FROM "MailRule" t WHERE t."id" = CASE WHEN g."subjectId"::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN g."subjectId"::text::uuid END);
DELETE FROM "GrantUse" g
WHERE g."subjectType" = 'mail.filter'
  AND g."subjectId"::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND NOT EXISTS (SELECT 1 FROM "MailRule" t WHERE t."id" = CASE WHEN g."subjectId"::text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN g."subjectId"::text::uuid END);
