-- A stored chat file can be carried by more than one message: the same person
-- sending the same bytes again points at the file already stored instead of
-- uploading a second copy. Additive and rerunnable; every existing row keeps
-- working with a null hash (it is simply never offered for reuse).
ALTER TABLE "ChatAttachment" ADD COLUMN IF NOT EXISTS "sha256" TEXT;
ALTER TABLE "ChatUpload" ADD COLUMN IF NOT EXISTS "sha256" TEXT;

CREATE INDEX IF NOT EXISTS "ChatAttachment_path_idx" ON "ChatAttachment"("path");
CREATE INDEX IF NOT EXISTS "ChatAttachment_sha256_idx" ON "ChatAttachment"("sha256");
CREATE INDEX IF NOT EXISTS "ChatUpload_path_idx" ON "ChatUpload"("path");
