-- Device pickers page the devices of an install by name.
CREATE INDEX IF NOT EXISTS "PlaceDevice_installedAppId_name_id_idx" ON "PlaceDevice"("installedAppId", "name", "id");
