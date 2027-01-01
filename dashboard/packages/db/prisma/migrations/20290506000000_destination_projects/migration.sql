-- The Deploy projects a notification destination is sent alerts about; none is all.
ALTER TABLE "NotificationDestination"
    ADD COLUMN IF NOT EXISTS "projectIds" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];
