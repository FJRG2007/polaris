-- What a backup run reports while it runs: bytes done, bytes expected, the steps
-- taken. Additive and nullable: every existing job simply has none.
ALTER TABLE "BackupJob" ADD COLUMN IF NOT EXISTS "progress" TEXT;
