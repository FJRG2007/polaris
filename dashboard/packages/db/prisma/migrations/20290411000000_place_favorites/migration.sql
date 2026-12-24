-- Each account's favorite things on the Places devices screen.
CREATE TABLE IF NOT EXISTS "PlaceFavorite" (
    "userId" UUID NOT NULL,
    "installedAppId" UUID NOT NULL,
    "target" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PlaceFavorite_pkey" PRIMARY KEY ("userId", "installedAppId", "target")
);

CREATE INDEX IF NOT EXISTS "PlaceFavorite_installedAppId_idx" ON "PlaceFavorite"("installedAppId");

ALTER TABLE "PlaceFavorite" DROP CONSTRAINT IF EXISTS "PlaceFavorite_userId_fkey";
ALTER TABLE "PlaceFavorite" ADD CONSTRAINT "PlaceFavorite_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
