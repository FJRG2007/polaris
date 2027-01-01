-- Changes asked for with an Idempotency-Key, and what each was answered.
CREATE TABLE IF NOT EXISTS "ApiKeyRequest" (
    "id" UUID NOT NULL,
    "keyId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "status" INTEGER,
    "answer" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ApiKeyRequest_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ApiKeyRequest_keyId_fkey" FOREIGN KEY ("keyId")
        REFERENCES "ApiKey"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ApiKeyRequest_keyId_name_key" ON "ApiKeyRequest"("keyId", "name");
CREATE INDEX IF NOT EXISTS "ApiKeyRequest_createdAt_idx" ON "ApiKeyRequest"("createdAt");
