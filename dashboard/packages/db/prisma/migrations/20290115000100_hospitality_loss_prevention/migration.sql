-- Loss prevention: a hash chain over the audit trail and the venue's settings.
-- Additive: events written before this keep null chain columns and are reported
-- as written before the chain (the append-only trigger forbids rewriting them).

ALTER TABLE "HospitalityAuditEvent" ADD COLUMN IF NOT EXISTS "seq" INTEGER;
ALTER TABLE "HospitalityAuditEvent" ADD COLUMN IF NOT EXISTS "prevHash" TEXT;
ALTER TABLE "HospitalityAuditEvent" ADD COLUMN IF NOT EXISTS "hash" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityAuditEvent_venueId_seq_key" ON "HospitalityAuditEvent"("venueId", "seq");

CREATE TABLE IF NOT EXISTS "HospitalityAuditChain" (
    "venueId" UUID NOT NULL,
    "seq" INTEGER NOT NULL DEFAULT 0,
    "head" TEXT NOT NULL DEFAULT '',
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "HospitalityAuditChain_pkey" PRIMARY KEY ("venueId")
);

-- The head only moves forward and is never deleted.
CREATE OR REPLACE FUNCTION hospitality_chain_forward() RETURNS trigger AS $$
BEGIN
    IF TG_OP = 'DELETE' OR NEW."seq" < OLD."seq" THEN
        RAISE EXCEPTION 'the hospitality audit chain only moves forward';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "HospitalityAuditChain_forward" ON "HospitalityAuditChain";
CREATE TRIGGER "HospitalityAuditChain_forward" BEFORE UPDATE OR DELETE ON "HospitalityAuditChain"
    FOR EACH ROW EXECUTE FUNCTION hospitality_chain_forward();

ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "lossPrevention" JSONB;
