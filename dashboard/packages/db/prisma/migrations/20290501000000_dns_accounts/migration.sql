-- Accounts at DNS hosts other than Cloudflare, and the ids their records keep.
CREATE TABLE IF NOT EXISTS "DnsAccount" (
    "id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DnsAccount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "DnsRecordAlias" (
    "zoneId" TEXT NOT NULL,
    "currentId" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DnsRecordAlias_pkey" PRIMARY KEY ("zoneId", "currentId")
);

CREATE INDEX IF NOT EXISTS "DnsRecordAlias_zoneId_recordId_idx" ON "DnsRecordAlias"("zoneId", "recordId");
