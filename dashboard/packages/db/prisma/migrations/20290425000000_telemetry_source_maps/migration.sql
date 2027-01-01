CREATE TABLE IF NOT EXISTS "TelemetrySourceBundle" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "checksum" TEXT NOT NULL,
    "release" TEXT,
    "dist" TEXT,
    "size" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TelemetrySourceBundle_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TelemetrySourceBundle_projectId_fkey" FOREIGN KEY ("projectId")
        REFERENCES "TelemetryProject"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "TelemetrySourceBundle_projectId_checksum_key" ON "TelemetrySourceBundle"("projectId", "checksum");
CREATE INDEX IF NOT EXISTS "TelemetrySourceBundle_projectId_release_idx" ON "TelemetrySourceBundle"("projectId", "release");

CREATE TABLE IF NOT EXISTS "TelemetrySourceFile" (
    "id" UUID NOT NULL,
    "bundleId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "debugId" TEXT,
    "url" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mapUrl" TEXT,
    "entry" TEXT NOT NULL,
    CONSTRAINT "TelemetrySourceFile_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "TelemetrySourceFile_bundleId_fkey" FOREIGN KEY ("bundleId")
        REFERENCES "TelemetrySourceBundle"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "TelemetrySourceFile_projectId_debugId_idx" ON "TelemetrySourceFile"("projectId", "debugId");
CREATE INDEX IF NOT EXISTS "TelemetrySourceFile_projectId_name_idx" ON "TelemetrySourceFile"("projectId", "name");
CREATE INDEX IF NOT EXISTS "TelemetrySourceFile_bundleId_idx" ON "TelemetrySourceFile"("bundleId");
