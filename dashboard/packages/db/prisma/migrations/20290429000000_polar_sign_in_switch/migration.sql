-- Permission modes in which Polar may not sign in with the person's vault.
ALTER TABLE "PolarPreference" ADD COLUMN IF NOT EXISTS "signInOff" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
