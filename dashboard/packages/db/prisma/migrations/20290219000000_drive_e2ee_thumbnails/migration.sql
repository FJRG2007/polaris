-- Encrypted Drive thumbnails: a small preview per file, made and sealed on the
-- uploading device under a key derived from the file's content key. The
-- server keeps opaque bytes it cannot open.
--
-- Additive only: one nullable column. Safe to run twice.
-- Reverse: ALTER TABLE "DriveE2eeNode" DROP COLUMN IF EXISTS "thumbnail";
ALTER TABLE "DriveE2eeNode" ADD COLUMN IF NOT EXISTS "thumbnail" BYTEA;
