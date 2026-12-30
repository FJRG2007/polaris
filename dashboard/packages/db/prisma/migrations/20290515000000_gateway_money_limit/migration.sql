-- A monthly limit in money for a client profile. Null is no limit. Safe to run twice.
ALTER TABLE "PolarGatewayProfile" ADD COLUMN IF NOT EXISTS "monthlyUsd" DOUBLE PRECISION;
