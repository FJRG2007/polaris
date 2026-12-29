-- Status page monitors: request options, assertions, certificate expiry,
-- heartbeats and alert state. Additive: every existing check keeps running as
-- it did (no redirects followed, no expected body beyond its keyword).
ALTER TABLE "StatusCheck"
    ADD COLUMN "method" TEXT NOT NULL DEFAULT 'GET',
    ADD COLUMN "headers" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "requestBody" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "followRedirects" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "keywordAbsent" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "jsonPath" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "jsonExpect" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "maxLatencyMs" INTEGER,
    ADD COLUMN "certWarnDays" INTEGER,
    ADD COLUMN "certExpiresAt" TIMESTAMP(3),
    ADD COLUMN "certWarnedFor" TIMESTAMP(3),
    ADD COLUMN "pushToken" TEXT,
    ADD COLUMN "graceSec" INTEGER NOT NULL DEFAULT 60,
    ADD COLUMN "lastBeatAt" TIMESTAMP(3),
    ADD COLUMN "beatDown" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "armedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN "failAfter" INTEGER NOT NULL DEFAULT 2,
    ADD COLUMN "failStreak" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "alertedDownAt" TIMESTAMP(3);

ALTER TABLE "StatusSample" ADD COLUMN "error" TEXT;

CREATE UNIQUE INDEX "StatusCheck_pushToken_key" ON "StatusCheck"("pushToken");
