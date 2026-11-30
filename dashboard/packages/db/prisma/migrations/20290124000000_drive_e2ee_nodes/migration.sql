-- Encrypted Drive nodes: one row per folder or file of an account's encrypted
-- Drive. Names, sizes and keys are sealed in the browser; the server keeps
-- ids, the tree's shape and opaque envelopes. Nothing reads this table until
-- the release constant and the account's own switch are both on.
--
-- Additive only: one new table. Safe to run twice.
-- Reverse: DROP TABLE IF EXISTS "DriveE2eeNode";
CREATE TABLE IF NOT EXISTS "DriveE2eeNode" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "parentId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "wrappedKey" BYTEA NOT NULL,
    "metadata" BYTEA NOT NULL,
    "nameTag" BYTEA NOT NULL,
    "versionId" UUID,
    "blobId" UUID,
    "sealedSize" BIGINT,
    "signature" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DriveE2eeNode_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "DriveE2eeNode_userId_parentId_nameTag_key" ON "DriveE2eeNode"("userId", "parentId", "nameTag");
CREATE INDEX IF NOT EXISTS "DriveE2eeNode_userId_parentId_idx" ON "DriveE2eeNode"("userId", "parentId");
ALTER TABLE "DriveE2eeNode" DROP CONSTRAINT IF EXISTS "DriveE2eeNode_userId_fkey";
ALTER TABLE "DriveE2eeNode" ADD CONSTRAINT "DriveE2eeNode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
