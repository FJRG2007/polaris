-- The root folder key envelope's signature by the account's Drive key. Null
-- on every existing row: the browser signs it once it has proved the root
-- against the account's own signed folder records.
ALTER TABLE "DriveE2eeAccount" ADD COLUMN IF NOT EXISTS "rootSignature" BYTEA;

-- A replaced generation keeps the signature its root envelope had, so the
-- root a rotation carries over is proved by it.
ALTER TABLE "DriveE2eeKeyGeneration" ADD COLUMN IF NOT EXISTS "rootSignature" BYTEA;

-- A lookup by blob for the commit's one-node-per-blob check and the orphaned
-- blob sweep. Not unique, so an install whose rows already repeat a blob still
-- migrates.
CREATE INDEX IF NOT EXISTS "DriveE2eeNode_blobId_idx" ON "DriveE2eeNode"("blobId");
