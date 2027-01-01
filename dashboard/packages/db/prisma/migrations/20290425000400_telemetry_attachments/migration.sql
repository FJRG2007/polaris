CREATE TABLE IF NOT EXISTS "TelemetryAttachment" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "eventId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "contentType" TEXT NOT NULL DEFAULT '',
    "size" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TelemetryAttachment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TelemetryAttachment_projectId_fkey" FOREIGN KEY ("projectId")
        REFERENCES "TelemetryProject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "TelemetryAttachment_projectId_eventId_idx" ON "TelemetryAttachment"("projectId", "eventId");
CREATE INDEX IF NOT EXISTS "TelemetryAttachment_projectId_createdAt_idx" ON "TelemetryAttachment"("projectId", "createdAt");

CREATE TABLE IF NOT EXISTS "TelemetryFeedback" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "eventId" TEXT,
    "name" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL DEFAULT '',
    "message" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TelemetryFeedback_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TelemetryFeedback_projectId_fkey" FOREIGN KEY ("projectId")
        REFERENCES "TelemetryProject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "TelemetryFeedback_projectId_eventId_idx" ON "TelemetryFeedback"("projectId", "eventId");
CREATE INDEX IF NOT EXISTS "TelemetryFeedback_projectId_createdAt_idx" ON "TelemetryFeedback"("projectId", "createdAt");
