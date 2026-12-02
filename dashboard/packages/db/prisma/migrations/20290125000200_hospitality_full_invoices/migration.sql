-- Full invoices (factura completa) of paid checks, and rectifying invoices for
-- money given back after one. Additive: two venue columns with defaults, one new
-- append-only table, nothing existing changes. Safe to run twice.
-- Reverse:
--   DROP TRIGGER IF EXISTS "HospitalityInvoice_append_only" ON "HospitalityInvoice";
--   DROP FUNCTION IF EXISTS hospitality_refuse_invoice_change();
--   DROP TABLE IF EXISTS "HospitalityInvoice";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "invoicePrefix";
--   ALTER TABLE "HospitalityVenue" DROP COLUMN IF EXISTS "invoiceRequestDays";
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "invoicePrefix" TEXT NOT NULL DEFAULT 'F';
ALTER TABLE "HospitalityVenue" ADD COLUMN IF NOT EXISTS "invoiceRequestDays" INTEGER;

CREATE TABLE IF NOT EXISTS "HospitalityInvoice" (
    "id" UUID NOT NULL,
    "venueId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'full',
    "number" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "replacesTicketNo" TEXT NOT NULL DEFAULT '',
    "correctsId" UUID,
    "refundId" UUID,
    "customerName" TEXT NOT NULL,
    "customerTaxId" TEXT NOT NULL,
    "customerAddress" TEXT NOT NULL DEFAULT '',
    "customerPostcode" TEXT NOT NULL DEFAULT '',
    "customerCity" TEXT NOT NULL DEFAULT '',
    "customerCountry" TEXT NOT NULL DEFAULT 'ES',
    "customerEmail" TEXT NOT NULL DEFAULT '',
    "seller" JSONB NOT NULL,
    "lines" JSONB NOT NULL,
    "adjustments" JSONB NOT NULL DEFAULT '[]',
    "taxes" JSONB NOT NULL,
    "total" INTEGER NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "token" TEXT NOT NULL,
    "via" TEXT NOT NULL DEFAULT 'staff',
    "byName" TEXT NOT NULL DEFAULT '',
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HospitalityInvoice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityInvoice_venueId_number_key" ON "HospitalityInvoice"("venueId", "number");
CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityInvoice_token_key" ON "HospitalityInvoice"("token");
CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityInvoice_refundId_key" ON "HospitalityInvoice"("refundId");
CREATE INDEX IF NOT EXISTS "HospitalityInvoice_venueId_issuedAt_idx" ON "HospitalityInvoice"("venueId", "issuedAt");
CREATE INDEX IF NOT EXISTS "HospitalityInvoice_orderId_idx" ON "HospitalityInvoice"("orderId");
-- One full invoice per check, however many tills or phones ask at once.
CREATE UNIQUE INDEX IF NOT EXISTS "HospitalityInvoice_full_orderId_key" ON "HospitalityInvoice"("orderId") WHERE "kind" = 'full';

DO $$ BEGIN
    ALTER TABLE "HospitalityInvoice" ADD CONSTRAINT "HospitalityInvoice_orderId_fkey"
        FOREIGN KEY ("orderId") REFERENCES "HospitalityOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- An invoice issued is a fiscal record: never edited, never removed. A mistake is
-- corrected by a rectifying invoice, never by changing this one.
CREATE OR REPLACE FUNCTION hospitality_refuse_invoice_change() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'hospitality: an invoice cannot be changed' USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "HospitalityInvoice_append_only" ON "HospitalityInvoice";
CREATE TRIGGER "HospitalityInvoice_append_only" BEFORE UPDATE OR DELETE ON "HospitalityInvoice"
    FOR EACH ROW EXECUTE FUNCTION hospitality_refuse_invoice_change();
