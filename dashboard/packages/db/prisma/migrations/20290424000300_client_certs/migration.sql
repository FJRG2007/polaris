-- Client certificates issued on a firewall scope.
CREATE TABLE IF NOT EXISTS "WafClientCert" (
    "id" UUID NOT NULL,
    "scopeType" TEXT NOT NULL,
    "scopeId" TEXT NOT NULL DEFAULT '',
    "name" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WafClientCert_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "WafClientCert_fingerprint_key" ON "WafClientCert"("fingerprint");
CREATE INDEX IF NOT EXISTS "WafClientCert_scopeType_scopeId_createdAt_idx"
    ON "WafClientCert"("scopeType", "scopeId", "createdAt");
