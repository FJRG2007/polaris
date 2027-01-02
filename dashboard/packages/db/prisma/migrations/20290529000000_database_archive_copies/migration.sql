-- The log archive of a PostgreSQL instance, kept on another machine too.
ALTER TABLE "ManagedDatabase" ADD COLUMN IF NOT EXISTS "recoveryFromCopy" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ManagedDatabase" ADD COLUMN IF NOT EXISTS "archiveCopyTo" UUID;
ALTER TABLE "ManagedDatabase" ADD COLUMN IF NOT EXISTS "archiveCopiedAt" TIMESTAMP(3);
ALTER TABLE "ManagedDatabase" ADD COLUMN IF NOT EXISTS "archiveLateAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "DatabaseArchiveCopy" (
    "id" UUID NOT NULL,
    "databaseId" UUID NOT NULL,
    "destinationId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "last" TEXT NOT NULL DEFAULT '',
    "path" TEXT NOT NULL,
    "bytes" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DatabaseArchiveCopy_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "DatabaseArchiveCopy_databaseId_kind_label_key" ON "DatabaseArchiveCopy"("databaseId", "kind", "label");
CREATE INDEX IF NOT EXISTS "DatabaseArchiveCopy_databaseId_kind_last_idx" ON "DatabaseArchiveCopy"("databaseId", "kind", "last");
ALTER TABLE "DatabaseArchiveCopy" DROP CONSTRAINT IF EXISTS "DatabaseArchiveCopy_databaseId_fkey";
ALTER TABLE "DatabaseArchiveCopy" ADD CONSTRAINT "DatabaseArchiveCopy_databaseId_fkey" FOREIGN KEY ("databaseId") REFERENCES "ManagedDatabase"("id") ON DELETE CASCADE ON UPDATE CASCADE;
