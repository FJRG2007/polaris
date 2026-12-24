-- A stored chat file can be carried by more than one message: the same person
-- sending the same bytes again points at the file already stored instead of
-- uploading a second copy. Additive and rerunnable; every existing row keeps
-- working with a null hash (it is simply never offered for reuse).
ALTER TABLE "ChatAttachment" ADD COLUMN IF NOT EXISTS "sha256" TEXT;
ALTER TABLE "ChatUpload" ADD COLUMN IF NOT EXISTS "sha256" TEXT;

-- Whether any row still points at a path, asked before its bytes are deleted.
CREATE INDEX IF NOT EXISTS "ChatAttachment_path_idx" ON "ChatAttachment"("path");
CREATE INDEX IF NOT EXISTS "ChatAttachment_posterPath_idx" ON "ChatAttachment"("posterPath");
CREATE INDEX IF NOT EXISTS "ChatAttachment_sha256_idx" ON "ChatAttachment"("sha256");
CREATE INDEX IF NOT EXISTS "ChatUpload_path_idx" ON "ChatUpload"("path");
CREATE INDEX IF NOT EXISTS "ChatScheduledFile_path_idx" ON "ChatScheduledFile"("path");
CREATE INDEX IF NOT EXISTS "ChatScheduledFile_posterPath_idx" ON "ChatScheduledFile"("posterPath");

-- Whether any row points under a conversation's folder, asked when one is
-- deleted (`LIKE 'polaris/chat/<id>/%'`). The indexes above follow the
-- database's collation, which a prefix search cannot walk unless it is "C";
-- these compare byte for byte, so it can. Not in the datamodel, which has no
-- syntax for an operator class on a plain index.
CREATE INDEX IF NOT EXISTS "ChatAttachment_path_prefix_idx" ON "ChatAttachment"("path" text_pattern_ops);
CREATE INDEX IF NOT EXISTS "ChatAttachment_posterPath_prefix_idx" ON "ChatAttachment"("posterPath" text_pattern_ops);
CREATE INDEX IF NOT EXISTS "ChatUpload_path_prefix_idx" ON "ChatUpload"("path" text_pattern_ops);
CREATE INDEX IF NOT EXISTS "ChatScheduledFile_path_prefix_idx" ON "ChatScheduledFile"("path" text_pattern_ops);
CREATE INDEX IF NOT EXISTS "ChatScheduledFile_posterPath_prefix_idx" ON "ChatScheduledFile"("posterPath" text_pattern_ops);
