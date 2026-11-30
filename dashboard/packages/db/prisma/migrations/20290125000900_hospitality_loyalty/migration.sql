-- Customers and loyalty at the till. Additive only: nullable or defaulted
-- columns and three new tables, nothing existing changes. Safe to run twice.
-- Reverse:
--   ALTER TABLE "HospitalityOrder" DROP COLUMN IF EXISTS "customerId";
--   ALTER TABLE "HospitalityOrder" DROP COLUMN IF EXISTS "rewardKind";
--   ALTER TABLE "HospitalityOrder" DROP COLUMN IF EXISTS "rewardLineId";
--   ALTER TABLE "HospitalityOrder" DROP COLUMN IF EXISTS "rewardUnits";
--   DROP INDEX IF EXISTS "HospitalityOrder_customerId_status_idx";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "loyaltyGroupId";
--   DROP TABLE IF EXISTS "HospitalityCustomer";
--   DROP TABLE IF EXISTS "HospitalityLoyaltyProgram";
--   DROP TABLE IF EXISTS "HospitalityLoyaltyEntry";
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "customerId" UUID;
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "rewardKind" TEXT NOT NULL DEFAULT '';
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "rewardLineId" UUID;
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "rewardUnits" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS "HospitalityOrder_customerId_status_idx" ON "HospitalityOrder"("customerId", "status");

ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "loyaltyGroupId" UUID;

CREATE TABLE IF NOT EXISTS "HospitalityCustomer" (
    "id" UUID NOT NULL,
    "groupId" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "name" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "phoneKey" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "allergies" TEXT NOT NULL DEFAULT '',
    "marketingConsent" BOOLEAN NOT NULL DEFAULT false,
    "consentAt" TIMESTAMP(3),
    "code" TEXT,
    "cardToken" TEXT,
    "erasedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HospitalityCustomer_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityCustomer_code_key" ON "HospitalityCustomer"("code");
CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityCustomer_cardToken_key" ON "HospitalityCustomer"("cardToken");
CREATE INDEX IF NOT EXISTS "HospitalityCustomer_groupId_erasedAt_name_idx" ON "HospitalityCustomer"("groupId", "erasedAt", "name");
CREATE INDEX IF NOT EXISTS "HospitalityCustomer_groupId_phoneKey_idx" ON "HospitalityCustomer"("groupId", "phoneKey");

CREATE TABLE IF NOT EXISTS "HospitalityLoyaltyProgram" (
    "groupId" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'off',
    "pointsPerEuro" INTEGER NOT NULL DEFAULT 1,
    "centsPer100" INTEGER NOT NULL DEFAULT 500,
    "minRedeem" INTEGER NOT NULL DEFAULT 100,
    "stampsForReward" INTEGER NOT NULL DEFAULT 9,
    "stampCategoryIds" UUID[] DEFAULT ARRAY[]::UUID[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HospitalityLoyaltyProgram_pkey" PRIMARY KEY ("groupId")
);

CREATE TABLE IF NOT EXISTS "HospitalityLoyaltyEntry" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "customerId" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "orderId" UUID,
    "unit" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "byName" TEXT NOT NULL DEFAULT '',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HospitalityLoyaltyEntry_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityLoyaltyEntry_key_key" ON "HospitalityLoyaltyEntry"("key");
CREATE INDEX IF NOT EXISTS "HospitalityLoyaltyEntry_customerId_unit_idx" ON "HospitalityLoyaltyEntry"("customerId", "unit");
CREATE INDEX IF NOT EXISTS "HospitalityLoyaltyEntry_orderId_idx" ON "HospitalityLoyaltyEntry"("orderId");
