-- Hospitality: "send later" on an order line. A held line stays pending on a
-- send and goes to its station only when its course is fired by hand ("Fire
-- next"). Additive: every existing line reads as not held, exactly as it
-- behaved before. Reversible with DROP COLUMN.
ALTER TABLE "HospitalityOrderLine" ADD COLUMN IF NOT EXISTS "held" BOOLEAN NOT NULL DEFAULT false;
