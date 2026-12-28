-- The devices screen reads a page at a time: by heading, and by room then heading.
CREATE INDEX "PlaceDevice_installedAppId_kind_zone_name_id_idx" ON "PlaceDevice"("installedAppId", "kind", "zone", "name", "id");
CREATE INDEX "PlaceDevice_installedAppId_roomId_kind_zone_name_id_idx" ON "PlaceDevice"("installedAppId", "roomId", "kind", "zone", "name", "id");
