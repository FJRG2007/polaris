-- Hospitality: import from another till (Maitre, Numier, a spreadsheet).
-- HospitalityImportKey maps each code of the other program to the row it
-- became, so a second import of the same file adds nothing; HospitalityImportRun
-- holds one import's chunks and what it created, for its undo. Additive: two
-- new tables, nothing existing changes. Reversible with DROP TABLE.
CREATE TABLE IF NOT EXISTS "HospitalityImportKey" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "targetId" UUID NOT NULL,
    "runId" UUID,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HospitalityImportKey_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityImportKey_venueId_source_entity_code_key" ON "HospitalityImportKey"("venueId", "source", "entity", "code");
CREATE INDEX IF NOT EXISTS "HospitalityImportKey_runId_idx" ON "HospitalityImportKey"("runId");

CREATE TABLE IF NOT EXISTS "HospitalityImportRun" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "actorId" UUID,
    "actorName" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'uploading',
    "parts" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "received" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL DEFAULT 0,
    "menuChangeId" UUID,
    "created" JSONB NOT NULL DEFAULT '{}',
    "summary" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "committedAt" TIMESTAMP(3),
    "undoneAt" TIMESTAMP(3),
    CONSTRAINT "HospitalityImportRun_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "HospitalityImportRun_venueId_at_idx" ON "HospitalityImportRun"("venueId", "at");
