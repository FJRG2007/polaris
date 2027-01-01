-- Email sent by applications through a mail server Polaris runs. Safe to run twice.
ALTER TABLE "MailServer"
    ADD COLUMN IF NOT EXISTS "settingsRevision" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "appSecret" BYTEA,
    ADD COLUMN IF NOT EXISTS "appSecretNonce" BYTEA,
    ADD COLUMN IF NOT EXISTS "appSecretKeyId" TEXT;

CREATE TABLE IF NOT EXISTS "MailAppSender" (
    "id" UUID NOT NULL,
    "serverId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "domain" TEXT NOT NULL,
    "trackOpens" BOOLEAN NOT NULL DEFAULT false,
    "trackClicks" BOOLEAN NOT NULL DEFAULT false,
    "lastSentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MailAppSender_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MailAppMessage" (
    "id" UUID NOT NULL,
    "serverId" UUID NOT NULL,
    "senderId" UUID,
    "requestKey" TEXT NOT NULL,
    "fromAddress" TEXT NOT NULL,
    "fromName" TEXT NOT NULL DEFAULT '',
    "subject" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'sending',
    "error" TEXT,
    "payload" BYTEA,
    "payloadNonce" BYTEA,
    "payloadKeyId" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "opens" INTEGER NOT NULL DEFAULT 0,
    "openedAt" TIMESTAMP(3),
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "clickedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MailAppMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MailAppRecipient" (
    "id" UUID NOT NULL,
    "messageId" UUID NOT NULL,
    "address" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'to',
    "status" TEXT NOT NULL DEFAULT 'sending',
    "detail" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MailAppRecipient_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "MailAppSuppression" (
    "serverId" UUID NOT NULL,
    "address" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MailAppSuppression_pkey" PRIMARY KEY ("serverId", "address")
);

CREATE UNIQUE INDEX IF NOT EXISTS "MailAppSender_projectId_key" ON "MailAppSender"("projectId");
CREATE INDEX IF NOT EXISTS "MailAppSender_serverId_idx" ON "MailAppSender"("serverId");
CREATE UNIQUE INDEX IF NOT EXISTS "MailAppMessage_requestKey_key" ON "MailAppMessage"("requestKey");
CREATE INDEX IF NOT EXISTS "MailAppMessage_serverId_id_idx" ON "MailAppMessage"("serverId", "id");
CREATE INDEX IF NOT EXISTS "MailAppMessage_senderId_id_idx" ON "MailAppMessage"("senderId", "id");
CREATE INDEX IF NOT EXISTS "MailAppMessage_nextAttemptAt_idx" ON "MailAppMessage"("nextAttemptAt");
CREATE UNIQUE INDEX IF NOT EXISTS "MailAppRecipient_messageId_address_key" ON "MailAppRecipient"("messageId", "address");

DO $$ BEGIN
    ALTER TABLE "MailAppSender" ADD CONSTRAINT "MailAppSender_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "MailServer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "MailAppSender" ADD CONSTRAINT "MailAppSender_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "MailAppMessage" ADD CONSTRAINT "MailAppMessage_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "MailServer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "MailAppMessage" ADD CONSTRAINT "MailAppMessage_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "MailAppSender"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "MailAppRecipient" ADD CONSTRAINT "MailAppRecipient_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "MailAppMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "MailAppSuppression" ADD CONSTRAINT "MailAppSuppression_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "MailServer"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
