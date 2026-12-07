-- Hospitality: which station a check's note is for ("all", "kitchen", "bar"). Additive; reversible with DROP COLUMN.
ALTER TABLE "HospitalityOrder" ADD COLUMN IF NOT EXISTS "noteTarget" TEXT NOT NULL DEFAULT 'all';
