-- The kitchen's Recent drawer reads what a station bumped in the last half hour:
-- lines by status and station, newest readyAt first. Additive; reversed by
-- dropping the index.
CREATE INDEX IF NOT EXISTS "HospitalityOrderLine_status_station_readyAt_idx" ON "HospitalityOrderLine"("status", "station", "readyAt");
