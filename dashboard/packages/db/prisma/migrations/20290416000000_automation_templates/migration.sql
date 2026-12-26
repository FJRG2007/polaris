-- Automations kept as templates; the document is the export file.
CREATE TABLE IF NOT EXISTS "AutomationSavedTemplate" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "orgId" UUID,
    "visibility" TEXT NOT NULL DEFAULT 'private',
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "document" JSONB NOT NULL,
    "linkToken" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutomationSavedTemplate_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AutomationSavedTemplate_linkToken_key" ON "AutomationSavedTemplate"("linkToken");
CREATE INDEX IF NOT EXISTS "AutomationSavedTemplate_ownerId_updatedAt_idx" ON "AutomationSavedTemplate"("ownerId", "updatedAt");
CREATE INDEX IF NOT EXISTS "AutomationSavedTemplate_orgId_visibility_updatedAt_idx" ON "AutomationSavedTemplate"("orgId", "visibility", "updatedAt");
