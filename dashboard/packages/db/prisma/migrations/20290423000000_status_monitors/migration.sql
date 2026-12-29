-- Status page monitors: request options, assertions, certificate expiry,
-- heartbeats and alert state. Additive: every existing check keeps running as
-- it did (no redirects followed, no expected body beyond its keyword).
ALTER TABLE "StatusCheck"
    ADD COLUMN IF NOT EXISTS "method" TEXT NOT NULL DEFAULT 'GET',
    ADD COLUMN IF NOT EXISTS "headers" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "requestBody" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "followRedirects" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "keywordAbsent" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "jsonPath" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "jsonExpect" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "maxLatencyMs" INTEGER,
    ADD COLUMN IF NOT EXISTS "certWarnDays" INTEGER,
    ADD COLUMN IF NOT EXISTS "certExpiresAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "certWarnedFor" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "pushToken" TEXT,
    ADD COLUMN IF NOT EXISTS "graceSec" INTEGER NOT NULL DEFAULT 60,
    ADD COLUMN IF NOT EXISTS "lastBeatAt" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "beatDown" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "armedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN IF NOT EXISTS "failAfter" INTEGER NOT NULL DEFAULT 2,
    ADD COLUMN IF NOT EXISTS "failStreak" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS "alertedDownAt" TIMESTAMP(3);

ALTER TABLE "StatusSample" ADD COLUMN IF NOT EXISTS "error" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "StatusCheck_pushToken_key" ON "StatusCheck"("pushToken");
