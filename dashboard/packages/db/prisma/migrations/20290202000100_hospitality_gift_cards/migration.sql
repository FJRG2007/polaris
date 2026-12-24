-- Gift cards and vouchers. Additive only: one nullable column and three new
-- tables, nothing existing changes. Safe to run twice.
-- Reverse:
--   ALTER TABLE "HospitalityOrder" DROP COLUMN IF EXISTS "voucherId";
--   DROP TABLE IF EXISTS "HospitalityGiftCardHold";
--   DROP TABLE IF EXISTS "HospitalityGiftCardMove";
--   DROP TABLE IF EXISTS "HospitalityGiftCard";
--   DROP FUNCTION IF EXISTS hospitality_refuse_gift_card_move_change();
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "voucherId" UUID;

CREATE TABLE IF NOT EXISTS "HospitalityGiftCard" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "venueIds" UUID[] DEFAULT ARRAY[]::UUID[],
    "kind" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "last4" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "batchId" UUID,
    "recipient" TEXT NOT NULL DEFAULT '',
    "message" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'active',
    "loaded" INTEGER NOT NULL DEFAULT 0,
    "balance" INTEGER NOT NULL DEFAULT 0,
    "rules" JSONB,
    "uses" INTEGER NOT NULL DEFAULT 0,
    "maxUses" INTEGER NOT NULL DEFAULT 1,
    "startsOn" TEXT,
    "expiresOn" TEXT,
    "voidReason" TEXT NOT NULL DEFAULT '',
    "replacedBy" UUID,
    "reissuedFrom" UUID,
    "byName" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HospitalityGiftCard_pkey" PRIMARY KEY ("id"),
    -- The last guard against spending twice: a balance or a use count never goes past its bounds.
    CONSTRAINT "HospitalityGiftCard_balance_check" CHECK ("balance" >= 0),
    CONSTRAINT "HospitalityGiftCard_uses_check" CHECK ("uses" >= 0 AND ("maxUses" = 0 OR "uses" <= "maxUses"))
);

CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityGiftCard_codeHash_key" ON "HospitalityGiftCard"("codeHash");
CREATE INDEX IF NOT EXISTS "HospitalityGiftCard_venueId_kind_status_createdAt_idx" ON "HospitalityGiftCard"("venueId", "kind", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "HospitalityGiftCard_batchId_idx" ON "HospitalityGiftCard"("batchId");

CREATE TABLE IF NOT EXISTS "HospitalityGiftCardMove" (
    "id" UUID NOT NULL,
    "cardId" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "balanceAfter" INTEGER NOT NULL,
    "method" TEXT NOT NULL DEFAULT '',
    "shiftId" UUID,
    "orderId" UUID,
    "paymentId" UUID,
    "reason" TEXT NOT NULL DEFAULT '',
    "byName" TEXT NOT NULL DEFAULT '',
    "offlineAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HospitalityGiftCardMove_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "HospitalityGiftCardMove_cardId_createdAt_idx" ON "HospitalityGiftCardMove"("cardId", "createdAt");
CREATE INDEX IF NOT EXISTS "HospitalityGiftCardMove_shiftId_kind_idx" ON "HospitalityGiftCardMove"("shiftId", "kind");
CREATE INDEX IF NOT EXISTS "HospitalityGiftCardMove_orderId_idx" ON "HospitalityGiftCardMove"("orderId");
CREATE INDEX IF NOT EXISTS "HospitalityGiftCardMove_venueId_createdAt_idx" ON "HospitalityGiftCardMove"("venueId", "createdAt");

DO $$ BEGIN
    ALTER TABLE "HospitalityGiftCardMove" ADD CONSTRAINT "HospitalityGiftCardMove_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "HospitalityGiftCard"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE OR REPLACE FUNCTION hospitality_refuse_gift_card_move_change() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'hospitality: a gift card move cannot be changed' USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "HospitalityGiftCardMove_append_only" ON "HospitalityGiftCardMove";
CREATE TRIGGER "HospitalityGiftCardMove_append_only" BEFORE UPDATE OR DELETE ON "HospitalityGiftCardMove"
    FOR EACH ROW EXECUTE FUNCTION hospitality_refuse_gift_card_move_change();

CREATE TABLE IF NOT EXISTS "HospitalityGiftCardHold" (
    "id" UUID NOT NULL,
    "cardId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "amount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HospitalityGiftCardHold_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityGiftCardHold_cardId_orderId_key" ON "HospitalityGiftCardHold"("cardId", "orderId");
CREATE INDEX IF NOT EXISTS "HospitalityGiftCardHold_orderId_idx" ON "HospitalityGiftCardHold"("orderId");

DO $$ BEGIN
    ALTER TABLE "HospitalityGiftCardHold" ADD CONSTRAINT "HospitalityGiftCardHold_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "HospitalityGiftCard"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
