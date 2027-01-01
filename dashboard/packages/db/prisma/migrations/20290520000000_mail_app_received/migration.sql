-- Email that arrives for a project's applications.
ALTER TABLE "MailAppSender" ADD COLUMN IF NOT EXISTS "receives" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "MailAppSender" ADD COLUMN IF NOT EXISTS "inboxSecret" BYTEA;
ALTER TABLE "MailAppSender" ADD COLUMN IF NOT EXISTS "inboxSecretNonce" BYTEA;
ALTER TABLE "MailAppSender" ADD COLUMN IF NOT EXISTS "inboxSecretKeyId" TEXT;

CREATE TABLE IF NOT EXISTS "MailAppReceived" (
    "id" UUID NOT NULL,
    "serverId" UUID NOT NULL,
    "senderId" UUID NOT NULL,
    "engineId" TEXT NOT NULL,
    "toAddress" TEXT NOT NULL,
    "fromAddress" TEXT NOT NULL,
    "fromName" TEXT NOT NULL DEFAULT '',
    "subject" TEXT NOT NULL DEFAULT '',
    "size" INTEGER NOT NULL DEFAULT 0,
    "attachments" BOOLEAN NOT NULL DEFAULT false,
    "spam" BOOLEAN NOT NULL DEFAULT false,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MailAppReceived_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MailAppReceived_serverId_fkey" FOREIGN KEY ("serverId")
        REFERENCES "MailServer"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "MailAppReceived_senderId_fkey" FOREIGN KEY ("senderId")
        REFERENCES "MailAppSender"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "MailAppReceived_senderId_engineId_key" ON "MailAppReceived"("senderId", "engineId");
CREATE INDEX IF NOT EXISTS "MailAppReceived_serverId_id_idx" ON "MailAppReceived"("serverId", "id");
CREATE INDEX IF NOT EXISTS "MailAppReceived_senderId_id_idx" ON "MailAppReceived"("senderId", "id");
CREATE INDEX IF NOT EXISTS "MailAppReceived_createdAt_idx" ON "MailAppReceived"("createdAt");
