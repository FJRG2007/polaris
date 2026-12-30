-- One target's history, newest first (the Router app's log of what it applied).
CREATE INDEX IF NOT EXISTS "AuditLog_targetId_at_idx" ON "AuditLog" ("targetId", "at");
