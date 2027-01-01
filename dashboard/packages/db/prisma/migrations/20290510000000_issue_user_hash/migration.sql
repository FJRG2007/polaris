-- What one person ran into, for their page in Analytics.
CREATE INDEX IF NOT EXISTS "TelemetryIssueUser_userHash_idx" ON "TelemetryIssueUser"("userHash");
