-- A site's payments, copied from its Stripe account.
CREATE TABLE IF NOT EXISTS "AnalyticsPaymentSource" (
    "siteId" UUID NOT NULL,
    "encryptedKey" BYTEA NOT NULL,
    "keyNonce" BYTEA NOT NULL,
    "keyKeyId" TEXT NOT NULL,
    "keyTail" TEXT NOT NULL,
    "live" BOOLEAN NOT NULL,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSyncAt" TIMESTAMP(3),
    "lastDeepAt" TIMESTAMP(3),
    "problem" TEXT,
    "historyCursor" TEXT,
    "historyDone" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "AnalyticsPaymentSource_pkey" PRIMARY KEY ("siteId")
);

CREATE TABLE IF NOT EXISTS "AnalyticsPayment" (
    "siteId" UUID NOT NULL,
    "id" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "currency" TEXT NOT NULL,
    "amount" DECIMAL(24,3) NOT NULL,
    "refunded" DECIMAL(24,3) NOT NULL DEFAULT 0,
    "payerHash" TEXT,

    CONSTRAINT "AnalyticsPayment_pkey" PRIMARY KEY ("siteId", "id")
);

CREATE TABLE IF NOT EXISTS "AnalyticsRecurringDay" (
    "siteId" UUID NOT NULL,
    "day" DATE NOT NULL,
    "currency" TEXT NOT NULL,
    "amount" DECIMAL(24,3) NOT NULL,
    "subscribers" INTEGER NOT NULL,

    CONSTRAINT "AnalyticsRecurringDay_pkey" PRIMARY KEY ("siteId", "day", "currency")
);

CREATE INDEX IF NOT EXISTS "AnalyticsPayment_siteId_at_idx" ON "AnalyticsPayment"("siteId", "at");
CREATE INDEX IF NOT EXISTS "AnalyticsPayment_siteId_payerHash_idx" ON "AnalyticsPayment"("siteId", "payerHash");
CREATE INDEX IF NOT EXISTS "AnalyticsPayment_at_idx" ON "AnalyticsPayment"("at");
CREATE INDEX IF NOT EXISTS "AnalyticsRecurringDay_day_idx" ON "AnalyticsRecurringDay"("day");

DO $$ BEGIN
    ALTER TABLE "AnalyticsPaymentSource" ADD CONSTRAINT "AnalyticsPaymentSource_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "AnalyticsSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "AnalyticsPayment" ADD CONSTRAINT "AnalyticsPayment_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "AnalyticsSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "AnalyticsRecurringDay" ADD CONSTRAINT "AnalyticsRecurringDay_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "AnalyticsSite"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
