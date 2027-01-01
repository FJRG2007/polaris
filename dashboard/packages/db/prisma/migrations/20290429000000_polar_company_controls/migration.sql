-- Company controls in Polar: who may use what, and how much. Additive; with no
-- rows nothing changes.
CREATE TABLE "PolarAccessPolicy" (
    "id" UUID NOT NULL,
    "scopeType" TEXT NOT NULL,
    "scopeId" UUID NOT NULL,
    "orgId" UUID,
    "rules" JSONB NOT NULL,
    "updatedById" UUID NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PolarAccessPolicy_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PolarAccessPolicy_scopeType_scopeId_key" ON "PolarAccessPolicy"("scopeType", "scopeId");
CREATE INDEX "PolarAccessPolicy_orgId_idx" ON "PolarAccessPolicy"("orgId");

CREATE TABLE "PolarSpendLimit" (
    "id" UUID NOT NULL,
    "scopeType" TEXT NOT NULL,
    "scopeId" UUID NOT NULL,
    "orgId" UUID,
    "provider" TEXT NOT NULL DEFAULT '',
    "model" TEXT NOT NULL DEFAULT '',
    "metric" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PolarSpendLimit_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PolarSpendLimit_scopeType_scopeId_provider_model_metric_per_key" ON "PolarSpendLimit"("scopeType", "scopeId", "provider", "model", "metric", "period");
CREATE INDEX "PolarSpendLimit_orgId_idx" ON "PolarSpendLimit"("orgId");

CREATE TABLE "PolarSpendCounter" (
    "limitId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "used" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "unpriced" INTEGER NOT NULL DEFAULT 0,
    "raised" DOUBLE PRECISION NOT NULL DEFAULT 0,
    CONSTRAINT "PolarSpendCounter_pkey" PRIMARY KEY ("limitId", "userId", "periodStart")
);
ALTER TABLE "PolarSpendCounter" ADD CONSTRAINT "PolarSpendCounter_limitId_fkey" FOREIGN KEY ("limitId") REFERENCES "PolarSpendLimit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PolarLimitRequest" (
    "id" UUID NOT NULL,
    "limitId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "orgId" UUID,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "granted" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "decidedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PolarLimitRequest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PolarLimitRequest_limitId_userId_periodStart_key" ON "PolarLimitRequest"("limitId", "userId", "periodStart");
CREATE INDEX "PolarLimitRequest_status_orgId_idx" ON "PolarLimitRequest"("status", "orgId");
ALTER TABLE "PolarLimitRequest" ADD CONSTRAINT "PolarLimitRequest_limitId_fkey" FOREIGN KEY ("limitId") REFERENCES "PolarSpendLimit"("id") ON DELETE CASCADE ON UPDATE CASCADE;
