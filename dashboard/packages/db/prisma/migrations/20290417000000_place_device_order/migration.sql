-- CreateTable
CREATE TABLE IF NOT EXISTS "PlaceDeviceOrder" (
    "userId" UUID NOT NULL,
    "installedAppId" UUID NOT NULL,
    "placeId" UUID NOT NULL,
    "targets" TEXT[],
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlaceDeviceOrder_pkey" PRIMARY KEY ("userId","installedAppId","placeId")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PlaceDeviceOrder_installedAppId_idx" ON "PlaceDeviceOrder"("installedAppId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PlaceDeviceOrder_placeId_idx" ON "PlaceDeviceOrder"("placeId");

-- AddForeignKey
ALTER TABLE "PlaceDeviceOrder" DROP CONSTRAINT IF EXISTS "PlaceDeviceOrder_userId_fkey";
ALTER TABLE "PlaceDeviceOrder" ADD CONSTRAINT "PlaceDeviceOrder_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlaceDeviceOrder" DROP CONSTRAINT IF EXISTS "PlaceDeviceOrder_placeId_fkey";
ALTER TABLE "PlaceDeviceOrder" ADD CONSTRAINT "PlaceDeviceOrder_placeId_fkey" FOREIGN KEY ("placeId") REFERENCES "Place"("id") ON DELETE CASCADE ON UPDATE CASCADE;
