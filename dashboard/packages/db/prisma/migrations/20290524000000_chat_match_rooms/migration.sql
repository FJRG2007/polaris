-- Conversations of game matches: marked so they stay off the chat list and are
-- deleted with their match.
ALTER TABLE "ChatChannel" ADD COLUMN IF NOT EXISTS "matchRoom" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS "ChatChannel_matchRoom_lastMessageAt_idx"
    ON "ChatChannel"("matchRoom", "lastMessageAt");

-- The ones already closed and left behind; the sweep deletes them with their files.
UPDATE "ChatChannel" SET "matchRoom" = true
WHERE "kind" = 'group'
    AND "archived"
    AND "private"
    AND NOT "membersMayInvite"
    AND NOT "membersMayEdit"
    AND "name" ~ '^Arcade [0-9A-HJKMNP-TV-Z]{6}$';
