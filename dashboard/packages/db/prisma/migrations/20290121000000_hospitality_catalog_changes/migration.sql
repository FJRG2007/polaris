-- The menu's change trail (bulk prices, imports, undo) and the column match kept per
-- spreadsheet layout. Additive: two new tables, nothing existing changes.
CREATE TABLE IF NOT EXISTS "HospitalityCatalogChange" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "actorId" UUID,
    "actorName" TEXT NOT NULL DEFAULT '',
    "payload" JSONB NOT NULL DEFAULT '{}',
    "revertsId" UUID,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HospitalityCatalogChange_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityCatalogChange_revertsId_key" ON "HospitalityCatalogChange"("revertsId");
CREATE INDEX IF NOT EXISTS "HospitalityCatalogChange_at_idx" ON "HospitalityCatalogChange"("at");

-- Same rule as the audit trail: a record of a change is never edited or removed.
DROP TRIGGER IF EXISTS "HospitalityCatalogChange_append_only" ON "HospitalityCatalogChange";
CREATE TRIGGER "HospitalityCatalogChange_append_only" BEFORE UPDATE OR DELETE ON "HospitalityCatalogChange"
    FOR EACH ROW EXECUTE FUNCTION hospitality_refuse_change();

CREATE TABLE IF NOT EXISTS "HospitalityImportMapping" (
    "key" TEXT NOT NULL,
    "columns" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HospitalityImportMapping_pkey" PRIMARY KEY ("key")
);
