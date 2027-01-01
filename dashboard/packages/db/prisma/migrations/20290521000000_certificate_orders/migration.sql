-- Every time a wildcard certificate was asked for, and how it ended.
CREATE TABLE IF NOT EXISTS "CertificateOrder" (
    "id" UUID NOT NULL,
    "domain" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "steps" TEXT NOT NULL DEFAULT '[]',
    "detail" TEXT,
    "expiresAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    CONSTRAINT "CertificateOrder_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "CertificateOrder_startedAt_idx" ON "CertificateOrder"("startedAt");
