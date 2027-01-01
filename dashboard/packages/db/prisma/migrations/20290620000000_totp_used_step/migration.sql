-- The newest authenticator time step already spent, so one code answers once.
ALTER TABLE "TwoFactor" ADD COLUMN IF NOT EXISTS "lastUsedStep" INTEGER;
