-- A message's edit history is read a page at a time, newest first, keyed on
-- (replacedAt, id) so two edits in the same millisecond keep their place across
-- a page boundary. This index serves that order directly, so a page costs the
-- same for a message edited twice or a million times.
--
-- Only adds. To reverse: drop "ChatMessageEdit_messageId_replacedAt_id_idx".

CREATE INDEX IF NOT EXISTS "ChatMessageEdit_messageId_replacedAt_id_idx" ON "ChatMessageEdit"("messageId", "replacedAt", "id");
