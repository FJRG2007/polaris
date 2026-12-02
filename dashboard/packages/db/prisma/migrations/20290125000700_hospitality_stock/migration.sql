-- Stock (inventario), recipes (escandallos), suppliers and purchase orders. Additive:
-- two columns with defaults and new tables; the one backfill marks the lines already
-- sent as taken, so stock never counts a sale from before it existed. Safe to run twice.
-- Reverse:
--   DROP TRIGGER IF EXISTS "HospitalityStockMovement_append_only" ON "HospitalityStockMovement";
--   DROP FUNCTION IF EXISTS hospitality_refuse_stock_movement_change();
--   DROP TABLE IF EXISTS "HospitalityStockCountLine";
--   DROP TABLE IF EXISTS "HospitalityStockCount";
--   DROP TABLE IF EXISTS "HospitalityPurchaseLine";
--   DROP TABLE IF EXISTS "HospitalityPurchaseOrder";
--   DROP TABLE IF EXISTS "HospitalitySupplier";
--   DROP TABLE IF EXISTS "HospitalityStockHold";
--   DROP TABLE IF EXISTS "HospitalityRecipe";
--   DROP TABLE IF EXISTS "HospitalityStockMovement";
--   DROP TABLE IF EXISTS "HospitalityStockLevel";
--   DROP TABLE IF EXISTS "HospitalityStockItem";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "stockAutoSoldOut";
--   ALTER TABLE "HospitalityOrderLine" DROP COLUMN IF EXISTS "stockAt";
ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "stockAt" TIMESTAMP(3);
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "stockAutoSoldOut" BOOLEAN NOT NULL DEFAULT false;

-- Lines the kitchen already has, and lines of checks already closed, were sold before
-- stock existed: they are marked taken so nothing takes them now.
UPDATE "HospitalityOrderLine" l SET "stockAt" = COALESCE(l."sentAt", l."createdAt")
WHERE l."stockAt" IS NULL AND (l."status" <> 'pending' OR EXISTS (
    SELECT 1 FROM "HospitalityOrder" o WHERE o."id" = l."orderId" AND o."status" NOT IN ('open', 'billed')
));

CREATE TABLE IF NOT EXISTS "HospitalityStockItem" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'unit',
    "sku" TEXT,
    "barcode" TEXT,
    "cost" INTEGER NOT NULL DEFAULT 0,
    "category" TEXT NOT NULL DEFAULT '',
    "productId" UUID,
    "supplierId" UUID,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HospitalityStockItem_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityStockItem_productId_key" ON "HospitalityStockItem"("productId");
CREATE INDEX IF NOT EXISTS "HospitalityStockItem_name_idx" ON "HospitalityStockItem"("name");
CREATE INDEX IF NOT EXISTS "HospitalityStockItem_barcode_idx" ON "HospitalityStockItem"("barcode");
CREATE INDEX IF NOT EXISTS "HospitalityStockItem_sku_idx" ON "HospitalityStockItem"("sku");
CREATE INDEX IF NOT EXISTS "HospitalityStockItem_category_idx" ON "HospitalityStockItem"("category");
CREATE INDEX IF NOT EXISTS "HospitalityStockItem_supplierId_idx" ON "HospitalityStockItem"("supplierId");

CREATE TABLE IF NOT EXISTS "HospitalityStockLevel" (
    "venueId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "onHand" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "low" DOUBLE PRECISION,
    "par" DOUBLE PRECISION,
    "lowSince" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HospitalityStockLevel_pkey" PRIMARY KEY ("venueId", "itemId")
);
CREATE INDEX IF NOT EXISTS "HospitalityStockLevel_itemId_idx" ON "HospitalityStockLevel"("itemId");

CREATE TABLE IF NOT EXISTS "HospitalityStockMovement" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "value" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL DEFAULT '',
    "orderId" UUID,
    "lineId" UUID,
    "purchaseOrderId" UUID,
    "countId" UUID,
    "byName" TEXT NOT NULL DEFAULT '',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HospitalityStockMovement_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "HospitalityStockMovement_venueId_at_idx" ON "HospitalityStockMovement"("venueId", "at");
CREATE INDEX IF NOT EXISTS "HospitalityStockMovement_venueId_kind_at_idx" ON "HospitalityStockMovement"("venueId", "kind", "at");
CREATE INDEX IF NOT EXISTS "HospitalityStockMovement_itemId_at_idx" ON "HospitalityStockMovement"("itemId", "at");

-- The ledger is a record of what happened: never edited, never removed.
CREATE OR REPLACE FUNCTION hospitality_refuse_stock_movement_change() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'hospitality: a stock movement cannot be changed' USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "HospitalityStockMovement_append_only" ON "HospitalityStockMovement";
CREATE TRIGGER "HospitalityStockMovement_append_only" BEFORE UPDATE OR DELETE ON "HospitalityStockMovement"
    FOR EACH ROW EXECUTE FUNCTION hospitality_refuse_stock_movement_change();

CREATE TABLE IF NOT EXISTS "HospitalityRecipe" (
    "id" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "optionId" TEXT NOT NULL DEFAULT '',
    "itemId" UUID NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'unit',

    CONSTRAINT "HospitalityRecipe_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityRecipe_productId_optionId_itemId_key" ON "HospitalityRecipe"("productId", "optionId", "itemId");
CREATE INDEX IF NOT EXISTS "HospitalityRecipe_itemId_idx" ON "HospitalityRecipe"("itemId");

CREATE TABLE IF NOT EXISTS "HospitalityStockHold" (
    "venueId" UUID NOT NULL,
    "productId" UUID NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HospitalityStockHold_pkey" PRIMARY KEY ("venueId", "productId")
);

CREATE TABLE IF NOT EXISTS "HospitalitySupplier" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "taxId" TEXT NOT NULL DEFAULT '',
    "contact" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "leadDays" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT NOT NULL DEFAULT '',
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HospitalitySupplier_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "HospitalitySupplier_name_idx" ON "HospitalitySupplier"("name");

CREATE TABLE IF NOT EXISTS "HospitalityPurchaseOrder" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "supplierId" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "note" TEXT NOT NULL DEFAULT '',
    "sentAt" TIMESTAMP(3),
    "receivedAt" TIMESTAMP(3),
    "byName" TEXT NOT NULL DEFAULT '',
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HospitalityPurchaseOrder_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityPurchaseOrder_venueId_number_key" ON "HospitalityPurchaseOrder"("venueId", "number");
CREATE INDEX IF NOT EXISTS "HospitalityPurchaseOrder_venueId_status_createdAt_idx" ON "HospitalityPurchaseOrder"("venueId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "HospitalityPurchaseOrder_supplierId_idx" ON "HospitalityPurchaseOrder"("supplierId");

CREATE TABLE IF NOT EXISTS "HospitalityPurchaseLine" (
    "id" UUID NOT NULL,
    "purchaseOrderId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "quantity" DOUBLE PRECISION NOT NULL,
    "received" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "unitCost" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "HospitalityPurchaseLine_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "HospitalityPurchaseLine_purchaseOrderId_idx" ON "HospitalityPurchaseLine"("purchaseOrderId");
CREATE INDEX IF NOT EXISTS "HospitalityPurchaseLine_itemId_idx" ON "HospitalityPurchaseLine"("itemId");
ALTER TABLE "HospitalityPurchaseLine" DROP CONSTRAINT IF EXISTS "HospitalityPurchaseLine_purchaseOrderId_fkey";
ALTER TABLE "HospitalityPurchaseLine" ADD CONSTRAINT "HospitalityPurchaseLine_purchaseOrderId_fkey" FOREIGN KEY ("purchaseOrderId") REFERENCES "HospitalityPurchaseOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "HospitalityStockCount" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "category" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'open',
    "byName" TEXT NOT NULL DEFAULT '',
    "appliedAt" TIMESTAMP(3),
    "appliedByName" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HospitalityStockCount_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "HospitalityStockCount_venueId_status_createdAt_idx" ON "HospitalityStockCount"("venueId", "status", "createdAt");

CREATE TABLE IF NOT EXISTS "HospitalityStockCountLine" (
    "countId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "counted" DOUBLE PRECISION,
    "expected" DOUBLE PRECISION,
    "value" INTEGER NOT NULL DEFAULT 0,
    "countedAt" TIMESTAMP(3),

    CONSTRAINT "HospitalityStockCountLine_pkey" PRIMARY KEY ("countId", "itemId")
);
CREATE INDEX IF NOT EXISTS "HospitalityStockCountLine_itemId_idx" ON "HospitalityStockCountLine"("itemId");
ALTER TABLE "HospitalityStockCountLine" DROP CONSTRAINT IF EXISTS "HospitalityStockCountLine_countId_fkey";
ALTER TABLE "HospitalityStockCountLine" ADD CONSTRAINT "HospitalityStockCountLine_countId_fkey" FOREIGN KEY ("countId") REFERENCES "HospitalityStockCount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
