-- When a request last arrived without the rotor its browser had shown (null since).
ALTER TABLE "SessionRisk" ADD COLUMN IF NOT EXISTS "rotorLostAt" TIMESTAMP(3);
