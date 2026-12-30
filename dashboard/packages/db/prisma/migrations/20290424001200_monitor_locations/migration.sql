ALTER TABLE "StatusCheck" ADD COLUMN "locations" TEXT[] DEFAULT ARRAY[]::TEXT[];

CREATE TABLE "MonitorPlaceSample" (
    "id" UUID NOT NULL,
    "checkId" UUID NOT NULL,
    "place" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL,
    "ok" BOOLEAN NOT NULL,
    "latencyMs" INTEGER,
    "error" TEXT,
    CONSTRAINT "MonitorPlaceSample_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MonitorPlaceSample_checkId_place_at_idx" ON "MonitorPlaceSample"("checkId", "place", "at");
CREATE INDEX "MonitorPlaceSample_at_idx" ON "MonitorPlaceSample"("at");

ALTER TABLE "MonitorPlaceSample" ADD CONSTRAINT "MonitorPlaceSample_checkId_fkey" FOREIGN KEY ("checkId") REFERENCES "StatusCheck"("id") ON DELETE CASCADE ON UPDATE CASCADE;
