-- Recently ended sessions are read from one account's entries within a window.
CREATE INDEX IF NOT EXISTS "AuditLog_actorId_at_idx" ON "AuditLog" ("actorId", "at");
