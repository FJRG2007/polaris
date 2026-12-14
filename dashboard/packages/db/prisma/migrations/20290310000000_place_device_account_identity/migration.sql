-- Which account at the maker a connection signed in to (a Tuya uid, a Philips
-- user), so the same one connected again is the same row rather than a second.
ALTER TABLE "PlaceDeviceAccount" ADD COLUMN IF NOT EXISTS "identityKey" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "PlaceDeviceAccount_installedAppId_connection_identityKey_key" ON "PlaceDeviceAccount"("installedAppId", "connection", "identityKey");
