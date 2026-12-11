-- Polar's memories become notes in Claude Code's shape: a kebab name unique
-- per person and scope, a one-line description, a kind, a longer body, a
-- scope (every chat, or one Polar project's), a pin, where it came from, and
-- how often a chat recalled it.
--
-- Additive and rerunnable: new columns with defaults, a backfill that only
-- touches rows still without a name, and indexes created only when missing.
-- Every existing sentence becomes the description of a "user" note that
-- reaches every chat, as it did before.
ALTER TABLE "PolarMemory" ALTER COLUMN "text" SET DEFAULT '';
ALTER TABLE "PolarMemory" ADD COLUMN IF NOT EXISTS "name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "PolarMemory" ADD COLUMN IF NOT EXISTS "description" TEXT NOT NULL DEFAULT '';
ALTER TABLE "PolarMemory" ADD COLUMN IF NOT EXISTS "kind" TEXT NOT NULL DEFAULT 'user';
ALTER TABLE "PolarMemory" ADD COLUMN IF NOT EXISTS "body" TEXT NOT NULL DEFAULT '';
ALTER TABLE "PolarMemory" ADD COLUMN IF NOT EXISTS "projectId" UUID;
ALTER TABLE "PolarMemory" ADD COLUMN IF NOT EXISTS "scopeKey" TEXT NOT NULL DEFAULT 'person';
ALTER TABLE "PolarMemory" ADD COLUMN IF NOT EXISTS "pinned" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PolarMemory" ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'chat';
ALTER TABLE "PolarMemory" ADD COLUMN IF NOT EXISTS "useCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "PolarMemory" ADD COLUMN IF NOT EXISTS "lastUsedAt" TIMESTAMP(3);

-- The name is the sentence as a kebab slug (accents folded, at most 48
-- characters); a second row of the same person with the same slug takes the
-- last six hex digits of its own id, so the same rows always get the same
-- names and the unique index below can be built. A row saved by hand (no
-- chat behind it) is marked as such.
UPDATE "PolarMemory" AS m
SET "name" = CASE WHEN n."rank" = 1 THEN n."slug" ELSE n."slug" || '-' || right(replace(m."id"::text, '-', ''), 6) END,
    "description" = CASE WHEN m."description" = '' THEN m."text" ELSE m."description" END,
    "source" = CASE WHEN m."threadId" IS NULL THEN 'manual' ELSE m."source" END
FROM (
    SELECT s."id",
           s."slug",
           row_number() OVER (PARTITION BY s."userId", s."slug" ORDER BY s."createdAt", s."id") AS "rank"
    FROM (
        SELECT "id",
               "userId",
               "createdAt",
               COALESCE(
                   NULLIF(
                       trim(BOTH '-' FROM left(
                           trim(BOTH '-' FROM regexp_replace(
                               translate(lower("text"), 'áàäâãéèëêíìïîóòöôõúùüûñç', 'aaaaaeeeeiiiiooooouuuunc'),
                               '[^a-z0-9]+', '-', 'g'
                           )),
                           48
                       )),
                       ''
                   ),
                   'memory'
               ) AS "slug"
        FROM "PolarMemory"
        WHERE "name" = ''
    ) AS s
) AS n
WHERE m."id" = n."id" AND m."name" = '';

CREATE UNIQUE INDEX IF NOT EXISTS "PolarMemory_userId_scopeKey_name_key" ON "PolarMemory"("userId", "scopeKey", "name");
CREATE INDEX IF NOT EXISTS "PolarMemory_userId_pinned_updatedAt_idx" ON "PolarMemory"("userId", "pinned", "updatedAt" DESC);
CREATE INDEX IF NOT EXISTS "PolarMemory_userId_projectId_idx" ON "PolarMemory"("userId", "projectId");
CREATE INDEX IF NOT EXISTS "PolarMemory_projectId_idx" ON "PolarMemory"("projectId");

ALTER TABLE "PolarMemory" DROP CONSTRAINT IF EXISTS "PolarMemory_projectId_fkey";
ALTER TABLE "PolarMemory" ADD CONSTRAINT "PolarMemory_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "PolarProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;
