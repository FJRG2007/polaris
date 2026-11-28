-- A refund or reopen taken on a device that had lost the network: it was
-- applied there at once, and the server checks the manager's say-so when it
-- arrives. One the server could not confirm is kept and flagged, never dropped.
-- Additive: every existing row is 'confirmed', as it was approved online.
-- Reversible: DROP COLUMN "confirmation", "offlineAt".
ALTER TABLE "HospitalityRefund" ADD COLUMN IF NOT EXISTS "confirmation" TEXT NOT NULL DEFAULT 'confirmed';
ALTER TABLE "HospitalityRefund" ADD COLUMN IF NOT EXISTS "offlineAt" TIMESTAMP(3);
