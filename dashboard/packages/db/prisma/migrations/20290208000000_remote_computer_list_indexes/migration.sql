-- Remote desktops: the computer list is filtered, sorted and paged in the
-- database, so each order and filter it offers gets an index. Additive and safe
-- to run twice.
CREATE INDEX IF NOT EXISTS "RemoteComputer_protocol_name_idx" ON "RemoteComputer"("protocol", "name");
CREATE INDEX IF NOT EXISTS "RemoteComputer_host_name_idx" ON "RemoteComputer"("host", "name");
CREATE INDEX IF NOT EXISTS "RemoteComputer_lastUsedAt_name_idx" ON "RemoteComputer"("lastUsedAt", "name");
CREATE INDEX IF NOT EXISTS "RemoteComputer_createdById_idx" ON "RemoteComputer"("createdById");
