-- Additive: a recovery key replaced by a signed one. It is sealed to no more, and stays openable for the history it holds.
ALTER TABLE "ChatRecoveryKey" ADD COLUMN IF NOT EXISTS "supersededAt" TIMESTAMP(3);
