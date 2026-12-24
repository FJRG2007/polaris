-- What the sign-out warning needs to know about a device. Additive: existing rows
-- read as not holding the key until they next register.
ALTER TABLE "MlsDevice" ADD COLUMN "holdsAccountKey" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "MlsDevice" ADD COLUMN "leavingAt" TIMESTAMP(3);
